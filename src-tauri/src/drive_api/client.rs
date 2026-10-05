use super::models::{
    CreateFileRequest, CreateFolderRequest, DownloadFileRequest, DriveApiError, DriveApiErrorCode,
    DriveDownload, DriveFileDto, DriveListPage, FilesListResponse, GenerateFileIdsRequest,
    GeneratedIdsResponse, GetFileRequest, ListFilesRequest, ListSharedDrivesRequest,
    PatchMetadataRequest, SharedDriveDto, SharedDrivesListResponse, TrashFileRequest,
    UpdateFileRequest,
};
use crate::http::{send_with_retry, HttpError, Retry};
use reqwest::header::{CONTENT_TYPE, IF_MATCH};
use reqwest::{RequestBuilder, Response};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use url::Url;

const DRIVE_API_BASE: &str = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_BASE: &str = "https://www.googleapis.com/upload/drive/v3";
const FILE_FIELDS: &str = "id,name,mimeType,parents,driveId,ownedByMe,trashed,version,size,md5Checksum,sha256Checksum,properties,capabilities(canListChildren,canAddChildren,canEdit,canDownload)";

#[derive(Deserialize)]
struct V2FileEtagDto {
    etag: String,
}

#[derive(Clone)]
pub struct DriveClient {
    client: reqwest::Client,
    api_base: Url,
    upload_base: Url,
    v2_api_base: Url,
    v2_upload_base: Url,
}

impl Default for DriveClient {
    fn default() -> Self {
        Self::new()
    }
}

impl DriveClient {
    pub fn new() -> Self {
        Self::with_bases(
            Url::parse(DRIVE_API_BASE).expect("fixed Drive API URL is valid"),
            Url::parse(DRIVE_UPLOAD_BASE).expect("fixed Drive upload URL is valid"),
        )
    }

    #[cfg(feature = "webdriver")]
    pub(crate) fn new_for_webdriver(api_base: Url, upload_base: Url) -> Self {
        Self::with_bases(api_base, upload_base)
    }

    fn with_bases(api_base: Url, upload_base: Url) -> Self {
        Self {
            client: reqwest::Client::new(),
            v2_api_base: v2_base_from_v3(&api_base),
            v2_upload_base: v2_base_from_v3(&upload_base),
            api_base,
            upload_base,
        }
    }

    fn endpoint(base: &Url, segments: &[&str]) -> Result<Url, DriveApiError> {
        let mut url = base.clone();
        url.path_segments_mut()
            .map_err(|_| invalid_response(None))?
            .extend(segments);
        Ok(url)
    }

    async fn send(
        &self,
        retry: Retry,
        file_id: Option<&str>,
        build: impl Fn() -> RequestBuilder,
    ) -> Result<Response, DriveApiError> {
        send_with_retry(retry, build)
            .await
            .map_err(|error| drive_error(error, file_id))
    }

    async fn get(
        &self,
        access_token: &str,
        url: Url,
        file_id: Option<&str>,
    ) -> Result<Response, DriveApiError> {
        self.send(Retry::Idempotent, file_id, || {
            self.client.get(url.clone()).bearer_auth(access_token)
        })
        .await
    }

    async fn json_response<T: DeserializeOwned>(
        response: Response,
        file_id: Option<&str>,
    ) -> Result<T, DriveApiError> {
        response
            .json::<T>()
            .await
            .map_err(|_| invalid_response(file_id))
    }

    async fn v2_etag_response(response: Response, file_id: &str) -> Result<String, DriveApiError> {
        let etag = Self::json_response::<V2FileEtagDto>(response, Some(file_id))
            .await?
            .etag;
        if etag.is_empty() {
            return Err(invalid_response(Some(file_id)));
        }
        Ok(etag)
    }

    async fn v2_etag(
        &self,
        access_token: &str,
        file_id: &str,
        supports_all_drives: bool,
    ) -> Result<String, DriveApiError> {
        let mut url = Self::endpoint(&self.v2_api_base, &["files", file_id])?;
        url.query_pairs_mut()
            .append_pair("supportsAllDrives", &supports_all_drives.to_string())
            .append_pair("fields", "etag");
        let response = self.get(access_token, url, Some(file_id)).await?;
        Self::v2_etag_response(response, file_id).await
    }

    async fn v3_file(
        &self,
        access_token: &str,
        file_id: &str,
        supports_all_drives: bool,
    ) -> Result<DriveFileDto, DriveApiError> {
        let mut url = Self::endpoint(&self.api_base, &["files", file_id])?;
        url.query_pairs_mut()
            .append_pair("supportsAllDrives", &supports_all_drives.to_string())
            .append_pair("fields", FILE_FIELDS);
        let response = self.get(access_token, url, Some(file_id)).await?;
        let mut file = Self::json_response::<DriveFileDto>(response, Some(file_id)).await?;
        file.etag = None;
        Ok(file)
    }

    /// v3 metadata has no ETag, so it is bracketed by v2 ETag reads; the ETag
    /// is returned only when it did not change around the v3 read.
    async fn consistent_file(
        &self,
        access_token: &str,
        file_id: &str,
        supports_all_drives: bool,
    ) -> Result<DriveFileDto, DriveApiError> {
        let mut before = self
            .v2_etag(access_token, file_id, supports_all_drives)
            .await?;
        self.etag_bracketed_file(access_token, file_id, supports_all_drives, &mut before)
            .await
    }

    /// Reads v3 metadata, then confirms `etag` is still current. The latest
    /// observed ETag seeds the next attempt, so a retry costs two calls.
    async fn etag_bracketed_file(
        &self,
        access_token: &str,
        file_id: &str,
        supports_all_drives: bool,
        etag: &mut String,
    ) -> Result<DriveFileDto, DriveApiError> {
        for _ in 0..3 {
            let mut file = self
                .v3_file(access_token, file_id, supports_all_drives)
                .await?;
            let after = self
                .v2_etag(access_token, file_id, supports_all_drives)
                .await?;
            if after == *etag {
                file.etag = Some(after);
                return Ok(file);
            }
            *etag = after;
        }
        Err(DriveApiError {
            code: DriveApiErrorCode::Conflict,
            message: "Drive file changed remotely".to_string(),
            status: None,
            retryable: false,
            file_id: Some(file_id.to_string()),
        })
    }

    async fn refreshed_after_v2_mutation(
        &self,
        access_token: &str,
        response: Response,
        file_id: &str,
        supports_all_drives: bool,
    ) -> Result<DriveFileDto, DriveApiError> {
        let mut etag = Self::v2_etag_response(response, file_id).await?;
        self.etag_bracketed_file(access_token, file_id, supports_all_drives, &mut etag)
            .await
    }

    pub async fn list_shared_drives(
        &self,
        access_token: &str,
        request: ListSharedDrivesRequest,
    ) -> Result<DriveListPage<SharedDriveDto>, DriveApiError> {
        let mut url = Self::endpoint(&self.api_base, &["drives"])?;
        {
            let mut query = url.query_pairs_mut();
            query.append_pair("fields", "nextPageToken,drives(id,name)");
            if let Some(page_size) = request.page_size {
                query.append_pair("pageSize", &page_size.to_string());
            }
            if let Some(page_token) = request.page_token.as_deref() {
                query.append_pair("pageToken", page_token);
            }
        }
        let response = self.get(access_token, url, None).await?;
        let page = Self::json_response::<SharedDrivesListResponse>(response, None).await?;
        Ok(DriveListPage {
            items: page.drives,
            next_page_token: page.next_page_token,
        })
    }

    pub async fn list_files(
        &self,
        access_token: &str,
        request: ListFilesRequest,
    ) -> Result<DriveListPage<DriveFileDto>, DriveApiError> {
        let mut url = Self::endpoint(&self.api_base, &["files"])?;
        {
            let mut query = url.query_pairs_mut();
            query.append_pair("fields", &format!("nextPageToken,files({FILE_FIELDS})"));
            query.append_pair("corpora", &request.corpora);
            query.append_pair(
                "includeItemsFromAllDrives",
                &request.include_items_from_all_drives.to_string(),
            );
            query.append_pair(
                "supportsAllDrives",
                &request.supports_all_drives.to_string(),
            );
            if let Some(filter) = request.query.as_deref() {
                query.append_pair("q", filter);
            }
            if let Some(drive_id) = request.drive_id.as_deref() {
                query.append_pair("driveId", drive_id);
            }
            if let Some(page_size) = request.page_size {
                query.append_pair("pageSize", &page_size.to_string());
            }
            if let Some(page_token) = request.page_token.as_deref() {
                query.append_pair("pageToken", page_token);
            }
        }
        let response = self.get(access_token, url, None).await?;
        let mut page = Self::json_response::<FilesListResponse>(response, None).await?;
        for file in &mut page.files {
            file.etag = None;
        }
        Ok(DriveListPage {
            items: page.files,
            next_page_token: page.next_page_token,
        })
    }

    pub async fn get_file(
        &self,
        access_token: &str,
        request: GetFileRequest,
    ) -> Result<DriveFileDto, DriveApiError> {
        self.consistent_file(access_token, &request.file_id, request.supports_all_drives)
            .await
    }

    pub async fn download_file(
        &self,
        access_token: &str,
        request: DownloadFileRequest,
    ) -> Result<DriveDownload, DriveApiError> {
        let file = self
            .consistent_file(access_token, &request.file_id, request.supports_all_drives)
            .await?;
        let mut url = Self::endpoint(&self.api_base, &["files", &request.file_id])?;
        url.query_pairs_mut()
            .append_pair("alt", "media")
            .append_pair(
                "supportsAllDrives",
                &request.supports_all_drives.to_string(),
            );
        let response = self.get(access_token, url, Some(&request.file_id)).await?;
        let bytes = response
            .bytes()
            .await
            .map_err(|_| invalid_response(Some(&request.file_id)))?
            .to_vec();
        Ok(DriveDownload { file, bytes })
    }

    pub async fn generate_file_ids(
        &self,
        access_token: &str,
        request: GenerateFileIdsRequest,
    ) -> Result<Vec<String>, DriveApiError> {
        let mut url = Self::endpoint(&self.api_base, &["files", "generateIds"])?;
        url.query_pairs_mut()
            .append_pair("count", &request.count.to_string())
            .append_pair("space", &request.space);
        let response = self.get(access_token, url, None).await?;
        Ok(Self::json_response::<GeneratedIdsResponse>(response, None)
            .await?
            .ids)
    }

    pub async fn create_folder(
        &self,
        access_token: &str,
        request: CreateFolderRequest,
    ) -> Result<DriveFileDto, DriveApiError> {
        let mut url = Self::endpoint(&self.api_base, &["files"])?;
        url.query_pairs_mut()
            .append_pair(
                "supportsAllDrives",
                &request.supports_all_drives.to_string(),
            )
            .append_pair("fields", FILE_FIELDS);
        let metadata = json!({
            "name": request.name,
            "mimeType": "application/vnd.google-apps.folder",
            "parents": [request.parent_id],
            "properties": request.properties,
        });
        let response = self
            .send(Retry::RateLimitOnly, None, || {
                self.client
                    .post(url.clone())
                    .bearer_auth(access_token)
                    .json(&metadata)
            })
            .await?;
        self.created_file(access_token, response, request.supports_all_drives)
            .await
    }

    pub async fn create_file(
        &self,
        access_token: &str,
        request: CreateFileRequest,
    ) -> Result<DriveFileDto, DriveApiError> {
        validate_mime_type(&request.mime_type, Some(&request.file_id))?;
        let parent_id = exactly_one_parent(&request.parents, Some(&request.file_id))?;
        let mut url = Self::endpoint(&self.upload_base, &["files"])?;
        url.query_pairs_mut()
            .append_pair("uploadType", "multipart")
            .append_pair(
                "supportsAllDrives",
                &request.supports_all_drives.to_string(),
            )
            .append_pair("fields", FILE_FIELDS);
        let metadata = json!({
            "id": request.file_id,
            "name": request.name,
            "mimeType": request.mime_type,
            "parents": [parent_id],
            "properties": request.properties,
        });
        let (content_type, body) =
            multipart_related_body(&metadata, &request.mime_type, &request.bytes);
        let response = self
            .send(Retry::RateLimitOnly, Some(&request.file_id), || {
                self.client
                    .post(url.clone())
                    .bearer_auth(access_token)
                    .header(CONTENT_TYPE, &content_type)
                    .body(body.clone())
            })
            .await?;
        self.created_file(access_token, response, request.supports_all_drives)
            .await
    }

    async fn created_file(
        &self,
        access_token: &str,
        response: Response,
        supports_all_drives: bool,
    ) -> Result<DriveFileDto, DriveApiError> {
        let id = Self::json_response::<DriveFileDto>(response, None)
            .await?
            .id;
        self.consistent_file(access_token, &id, supports_all_drives)
            .await
    }

    pub async fn update_file(
        &self,
        access_token: &str,
        request: UpdateFileRequest,
    ) -> Result<DriveFileDto, DriveApiError> {
        let file_id = request.file_id.as_str();
        validate_mime_type(&request.mime_type, Some(file_id))?;
        let requested_parent = exactly_one_parent(&request.parents, Some(file_id))?;
        let current = self
            .v3_file(access_token, file_id, request.supports_all_drives)
            .await?;
        let current_parent = exactly_one_parent(&current.parents, Some(file_id))?;
        let mut url = Self::endpoint(&self.v2_upload_base, &["files", file_id])?;
        {
            let mut query = url.query_pairs_mut();
            query
                .append_pair("uploadType", "multipart")
                .append_pair(
                    "supportsAllDrives",
                    &request.supports_all_drives.to_string(),
                )
                .append_pair("fields", "etag");
            if requested_parent != current_parent {
                query
                    .append_pair("addParents", requested_parent)
                    .append_pair("removeParents", current_parent);
            }
        }
        let mut metadata = Map::new();
        if let Some(name) = &request.name {
            metadata.insert("title".to_string(), Value::String(name.clone()));
        }
        metadata.insert(
            "mimeType".to_string(),
            Value::String(request.mime_type.clone()),
        );
        metadata.insert("properties".to_string(), v2_properties(&request.properties));
        let (content_type, body) =
            multipart_related_body(&Value::Object(metadata), &request.mime_type, &request.bytes);
        let response = self
            .send(Retry::RateLimitOnly, Some(file_id), || {
                self.client
                    .put(url.clone())
                    .bearer_auth(access_token)
                    .header(IF_MATCH, &request.if_match)
                    .header(CONTENT_TYPE, &content_type)
                    .body(body.clone())
            })
            .await?;
        self.refreshed_after_v2_mutation(
            access_token,
            response,
            file_id,
            request.supports_all_drives,
        )
        .await
    }

    pub async fn patch_metadata(
        &self,
        access_token: &str,
        request: PatchMetadataRequest,
    ) -> Result<DriveFileDto, DriveApiError> {
        let file_id = request.file_id.as_str();
        let mut url = Self::endpoint(&self.v2_api_base, &["files", file_id])?;
        {
            let mut query = url.query_pairs_mut();
            query.append_pair(
                "supportsAllDrives",
                &request.supports_all_drives.to_string(),
            );
            query.append_pair("fields", "etag");
            if let Some(add_parents) = request.add_parents.as_deref() {
                query.append_pair("addParents", add_parents);
            }
            if let Some(remove_parents) = request.remove_parents.as_deref() {
                query.append_pair("removeParents", remove_parents);
            }
        }
        let mut metadata = Map::new();
        if let Some(name) = &request.name {
            metadata.insert("title".to_string(), Value::String(name.clone()));
        }
        if let Some(properties) = &request.properties {
            metadata.insert("properties".to_string(), v2_properties(properties));
        }
        let response = self
            .send(Retry::RateLimitOnly, Some(file_id), || {
                self.client
                    .patch(url.clone())
                    .bearer_auth(access_token)
                    .header(IF_MATCH, &request.if_match)
                    .json(&metadata)
            })
            .await?;
        self.refreshed_after_v2_mutation(
            access_token,
            response,
            file_id,
            request.supports_all_drives,
        )
        .await
    }

    /// Not exposed as an app command; used by the live Drive integration test
    /// (`tests/drive_live.rs`) to clean up disposable files.
    pub async fn trash_file(
        &self,
        access_token: &str,
        request: TrashFileRequest,
    ) -> Result<DriveFileDto, DriveApiError> {
        let file_id = request.file_id.as_str();
        let mut url = Self::endpoint(&self.v2_api_base, &["files", file_id, "trash"])?;
        url.query_pairs_mut()
            .append_pair(
                "supportsAllDrives",
                &request.supports_all_drives.to_string(),
            )
            .append_pair("fields", "etag");
        let response = self
            .send(Retry::RateLimitOnly, Some(file_id), || {
                self.client
                    .post(url.clone())
                    .bearer_auth(access_token)
                    .header(IF_MATCH, &request.if_match)
            })
            .await?;
        self.refreshed_after_v2_mutation(
            access_token,
            response,
            file_id,
            request.supports_all_drives,
        )
        .await
    }
}

fn v2_base_from_v3(v3_base: &Url) -> Url {
    let mut v2_base = v3_base.clone();
    let path = v3_base.path().trim_end_matches('/');
    let prefix = path.strip_suffix("/v3").unwrap_or(path);
    v2_base.set_path(&format!("{prefix}/v2"));
    v2_base
}

fn v2_properties(properties: &std::collections::HashMap<String, String>) -> Value {
    let mut properties = properties.iter().collect::<Vec<_>>();
    properties.sort_unstable();
    properties
        .into_iter()
        .map(|(key, value)| json!({ "key": key, "value": value, "visibility": "PUBLIC" }))
        .collect()
}

fn multipart_related_body(metadata: &Value, mime_type: &str, bytes: &[u8]) -> (String, Vec<u8>) {
    let metadata = metadata.to_string();
    let contains = |content: &[u8], needle: &str| {
        content
            .windows(needle.len())
            .any(|window| window == needle.as_bytes())
    };
    let boundary = (0u64..)
        .map(|n| format!("lotus-drive-boundary-{n}"))
        .find(|boundary| !contains(metadata.as_bytes(), boundary) && !contains(bytes, boundary))
        .expect("an unused boundary exists");
    let mut body = Vec::with_capacity(metadata.len() + bytes.len() + 256);
    body.extend_from_slice(
        format!("--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n").as_bytes(),
    );
    body.extend_from_slice(metadata.as_bytes());
    body.extend_from_slice(
        format!("\r\n--{boundary}\r\nContent-Type: {mime_type}\r\n\r\n").as_bytes(),
    );
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    (format!("multipart/related; boundary={boundary}"), body)
}

/// Accepts a bare `type/subtype` media type; it is written verbatim into a
/// multipart part header, so anything else is rejected.
fn validate_mime_type(mime_type: &str, file_id: Option<&str>) -> Result<(), DriveApiError> {
    let is_token = |part: &str| {
        !part.is_empty()
            && part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"!#$&-^_.+".contains(&byte))
    };
    match mime_type.split_once('/') {
        Some((kind, subtype)) if is_token(kind) && is_token(subtype) => Ok(()),
        _ => Err(invalid_response(file_id)),
    }
}

fn exactly_one_parent<'a>(
    parents: &'a [String],
    file_id: Option<&str>,
) -> Result<&'a str, DriveApiError> {
    match parents {
        [parent] => Ok(parent),
        _ => Err(invalid_response(file_id)),
    }
}

fn drive_error(error: HttpError, file_id: Option<&str>) -> DriveApiError {
    let file_id = file_id.map(str::to_string);
    let failure = match error {
        HttpError::Transport(_) => {
            return DriveApiError {
                code: DriveApiErrorCode::Offline,
                message: "Drive request could not reach the service".to_string(),
                status: None,
                retryable: true,
                file_id,
            }
        }
        HttpError::Status(failure) => failure,
    };
    let (code, message) = match failure.status.as_u16() {
        _ if failure.is_rate_limited() => (
            DriveApiErrorCode::RateLimited,
            "Drive rate limit was reached",
        ),
        401 => (
            DriveApiErrorCode::Authorization,
            "Drive authorization failed",
        ),
        403 => (DriveApiErrorCode::Permission, "Drive permission was denied"),
        404 => (DriveApiErrorCode::NotFound, "Drive file was not found"),
        409 => (DriveApiErrorCode::Conflict, "Drive file already exists"),
        412 => (DriveApiErrorCode::Conflict, "Drive file changed remotely"),
        500..=599 => (DriveApiErrorCode::Server, "Drive service failed"),
        _ => (
            DriveApiErrorCode::InvalidResponse,
            "Drive request was rejected",
        ),
    };
    DriveApiError {
        code,
        message: message.to_string(),
        status: Some(failure.status.as_u16()),
        retryable: failure.is_transient(),
        file_id,
    }
}

fn invalid_response(file_id: Option<&str>) -> DriveApiError {
    DriveApiError {
        code: DriveApiErrorCode::InvalidResponse,
        message: "Drive returned an invalid response".to_string(),
        status: None,
        retryable: false,
        file_id: file_id.map(str::to_string),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use httpmock::prelude::*;
    use httpmock::Method::{PATCH, PUT};
    use std::collections::HashMap;

    fn file_json(id: &str, version: &str) -> Value {
        json!({
            "id": id,
            "name": format!("invoice-{version}.pdf"),
            "mimeType": "application/pdf",
            "parents": ["folder-1"],
            "driveId": "drive-1",
            "ownedByMe": false,
            "trashed": false,
            "version": version,
            "properties": { "lotusSchema": "1" },
            "capabilities": { "canEdit": true, "canDownload": true }
        })
    }

    fn test_client(server: &MockServer) -> DriveClient {
        DriveClient::with_bases(
            Url::parse(&format!("{}/drive/v3", server.base_url())).unwrap(),
            Url::parse(&format!("{}/upload/drive/v3", server.base_url())).unwrap(),
        )
    }

    /// Mocks the v3 metadata read and v2 ETag read used to confirm a file.
    fn mock_file_reads<'a>(
        server: &'a MockServer,
        id: &str,
        etag: &str,
    ) -> (httpmock::Mock<'a>, httpmock::Mock<'a>) {
        let metadata = server.mock(|when, then| {
            when.method(GET)
                .path(format!("/drive/v3/files/{id}"))
                .query_param("supportsAllDrives", "true")
                .query_param("fields", FILE_FIELDS)
                .header("authorization", "Bearer token");
            then.status(200).json_body(file_json(id, "4"));
        });
        let etag_read = server.mock(|when, then| {
            when.method(GET)
                .path(format!("/drive/v2/files/{id}"))
                .query_param("supportsAllDrives", "true")
                .query_param("fields", "etag")
                .header("authorization", "Bearer token");
            then.status(200).json_body(json!({ "etag": etag }));
        });
        (metadata, etag_read)
    }

    fn create_file_request(parents: Vec<String>) -> CreateFileRequest {
        CreateFileRequest {
            file_id: "reserved-file-1".to_string(),
            name: "invoice.pdf".to_string(),
            parents,
            mime_type: "application/pdf".to_string(),
            properties: HashMap::from([("lotusSchema".to_string(), "1".to_string())]),
            bytes: vec![0, 255, 13, 10, 128, 42],
            supports_all_drives: true,
        }
    }

    fn create_folder_request() -> CreateFolderRequest {
        CreateFolderRequest {
            name: "August 2026".to_string(),
            parent_id: "root-folder".to_string(),
            properties: HashMap::new(),
            supports_all_drives: true,
        }
    }

    fn update_request(parents: Vec<String>) -> UpdateFileRequest {
        UpdateFileRequest {
            file_id: "file-1".to_string(),
            name: Some("invoice-updated.pdf".to_string()),
            parents,
            mime_type: "application/pdf".to_string(),
            properties: HashMap::from([("lotusSchema".to_string(), "1".to_string())]),
            bytes: vec![0, 254, 13, 10, 129, 43],
            if_match: "\"file-1-v3\"".to_string(),
            supports_all_drives: true,
        }
    }

    fn patch_request() -> PatchMetadataRequest {
        PatchMetadataRequest {
            file_id: "file-1".to_string(),
            name: Some("renamed.pdf".to_string()),
            properties: Some(HashMap::from([(
                "lotusSchema".to_string(),
                "1".to_string(),
            )])),
            add_parents: Some("folder-2".to_string()),
            remove_parents: Some("folder-1".to_string()),
            if_match: "\"file-1-v3\"".to_string(),
            supports_all_drives: true,
        }
    }

    fn get_request() -> GetFileRequest {
        GetFileRequest {
            file_id: "file-1".to_string(),
            supports_all_drives: true,
        }
    }

    /// Parses a multipart/related body into (metadata JSON, media type, media bytes).
    fn parse_multipart(request: &HttpMockRequest) -> Option<(Value, String, Vec<u8>)> {
        let content_type = request
            .headers
            .as_ref()?
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("content-type"))?
            .1
            .clone();
        let boundary = content_type.strip_prefix("multipart/related; boundary=")?;
        let body = request.body.as_deref()?;
        let head = format!("--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n");
        let rest = body.strip_prefix(head.as_bytes())?;
        let separator = format!("\r\n--{boundary}\r\nContent-Type: ");
        let split = rest
            .windows(separator.len())
            .position(|window| window == separator.as_bytes())?;
        let metadata = serde_json::from_slice(&rest[..split]).ok()?;
        let media = &rest[split + separator.len()..];
        let header_end = media.windows(4).position(|window| window == b"\r\n\r\n")?;
        let media_type = String::from_utf8(media[..header_end].to_vec()).ok()?;
        let closing = format!("\r\n--{boundary}--\r\n");
        let bytes = media[header_end + 4..].strip_suffix(closing.as_bytes())?;
        Some((metadata, media_type, bytes.to_vec()))
    }

    #[tokio::test]
    async fn list_files_sends_filters_and_never_returns_v3_etags() {
        let server = MockServer::start();
        let list = server.mock(|when, then| {
            when.method(GET)
                .path("/drive/v3/files")
                .query_param("q", "'folder-1' in parents")
                .query_param("driveId", "drive-1")
                .query_param("corpora", "drive")
                .query_param("includeItemsFromAllDrives", "true")
                .query_param("supportsAllDrives", "true")
                .query_param("pageSize", "25")
                .query_param("pageToken", "page-2")
                .query_param("fields", format!("nextPageToken,files({FILE_FIELDS})"));
            let mut file = file_json("file-1", "3");
            file["etag"] = json!("v3-etag-must-not-leak");
            then.status(200)
                .json_body(json!({ "files": [file], "nextPageToken": "page-3" }));
        });

        let result = test_client(&server)
            .list_files(
                "token",
                ListFilesRequest {
                    query: Some("'folder-1' in parents".to_string()),
                    drive_id: Some("drive-1".to_string()),
                    corpora: "drive".to_string(),
                    include_items_from_all_drives: true,
                    supports_all_drives: true,
                    page_size: Some(25),
                    page_token: Some("page-2".to_string()),
                },
            )
            .await
            .unwrap();

        list.assert();
        assert_eq!(result.next_page_token.as_deref(), Some("page-3"));
        assert!(result.items[0].capabilities.can_edit);
        assert_eq!(result.items[0].etag, None);
    }

    #[tokio::test]
    async fn get_and_download_return_the_confirmed_v2_etag() {
        let server = MockServer::start();
        let (metadata, etag) = mock_file_reads(&server, "file-1", "\"file-1-v3\"");
        let download = server.mock(|when, then| {
            when.method(GET)
                .path("/drive/v3/files/file-1")
                .query_param("alt", "media")
                .query_param("supportsAllDrives", "true");
            then.status(200).body("pdf bytes");
        });
        let client = test_client(&server);

        let fetched = client.get_file("token", get_request()).await.unwrap();
        let downloaded = client
            .download_file(
                "token",
                DownloadFileRequest {
                    file_id: "file-1".to_string(),
                    supports_all_drives: true,
                },
            )
            .await
            .unwrap();

        metadata.assert_hits(2);
        etag.assert_hits(4);
        download.assert();
        assert_eq!(fetched.etag.as_deref(), Some("\"file-1-v3\""));
        assert_eq!(downloaded.file.etag.as_deref(), Some("\"file-1-v3\""));
        assert_eq!(downloaded.bytes, b"pdf bytes");
    }

    #[tokio::test]
    async fn create_folder_and_file_send_v3_metadata_and_confirm_the_result() {
        let server = MockServer::start();
        let folder = server.mock(|when, then| {
            when.method(POST)
                .path("/drive/v3/files")
                .query_param("supportsAllDrives", "true")
                .json_body(json!({
                    "name": "August 2026",
                    "mimeType": "application/vnd.google-apps.folder",
                    "parents": ["root-folder"],
                    "properties": {}
                }));
            then.status(200).json_body(file_json("file-1", "1"));
        });
        let file = server.mock(|when, then| {
            when.method(POST)
                .path("/upload/drive/v3/files")
                .query_param("uploadType", "multipart")
                .query_param("supportsAllDrives", "true")
                .matches(|request| {
                    parse_multipart(request)
                        == Some((
                            json!({
                                "id": "reserved-file-1",
                                "name": "invoice.pdf",
                                "mimeType": "application/pdf",
                                "parents": ["folder-1"],
                                "properties": {"lotusSchema": "1"}
                            }),
                            "application/pdf".to_string(),
                            vec![0, 255, 13, 10, 128, 42],
                        ))
                });
            then.status(200).json_body(file_json("file-1", "1"));
        });
        let (metadata, etag) = mock_file_reads(&server, "file-1", "\"file-v1\"");
        let client = test_client(&server);

        let created_folder = client
            .create_folder("token", create_folder_request())
            .await
            .unwrap();
        let created_file = client
            .create_file("token", create_file_request(vec!["folder-1".to_string()]))
            .await
            .unwrap();

        folder.assert();
        file.assert();
        metadata.assert_hits(2);
        etag.assert_hits(4);
        assert_eq!(created_folder.etag.as_deref(), Some("\"file-v1\""));
        assert_eq!(created_file.etag.as_deref(), Some("\"file-v1\""));
    }

    #[tokio::test]
    async fn conditional_update_moves_parent_and_returns_refreshed_metadata() {
        let server = MockServer::start();
        let update = server.mock(|when, then| {
            when.method(PUT)
                .path("/upload/drive/v2/files/file-1")
                .query_param("uploadType", "multipart")
                .query_param("fields", "etag")
                .query_param("addParents", "folder-2")
                .query_param("removeParents", "folder-1")
                .header("if-match", "\"file-1-v3\"")
                .matches(|request| {
                    parse_multipart(request)
                        == Some((
                            json!({
                                "title": "invoice-updated.pdf",
                                "mimeType": "application/pdf",
                                "properties": [{
                                    "key": "lotusSchema",
                                    "value": "1",
                                    "visibility": "PUBLIC"
                                }]
                            }),
                            "application/pdf".to_string(),
                            vec![0, 254, 13, 10, 129, 43],
                        ))
                });
            then.status(200)
                .json_body(json!({ "etag": "\"file-1-v4\"" }));
        });
        let (metadata, etag) = mock_file_reads(&server, "file-1", "\"file-1-v4\"");

        let result = test_client(&server)
            .update_file("token", update_request(vec!["folder-2".to_string()]))
            .await
            .unwrap();

        update.assert();
        metadata.assert_hits(2);
        etag.assert_hits(1);
        assert_eq!(result.etag.as_deref(), Some("\"file-1-v4\""));
    }

    #[tokio::test]
    async fn patch_and_trash_use_v2_if_match_and_refresh_v3_metadata() {
        let server = MockServer::start();
        let patch = server.mock(|when, then| {
            when.method(PATCH)
                .path("/drive/v2/files/file-1")
                .query_param("addParents", "folder-2")
                .query_param("removeParents", "folder-1")
                .query_param("fields", "etag")
                .header("if-match", "\"file-1-v3\"")
                .json_body(json!({
                    "title": "renamed.pdf",
                    "properties": [{ "key": "lotusSchema", "value": "1", "visibility": "PUBLIC" }]
                }));
            then.status(200)
                .json_body(json!({ "etag": "\"file-1-v4\"" }));
        });
        let trash = server.mock(|when, then| {
            when.method(POST)
                .path("/drive/v2/files/file-1/trash")
                .query_param("fields", "etag")
                .header("if-match", "\"file-1-v3\"");
            then.status(200)
                .json_body(json!({ "etag": "\"file-1-v4\"" }));
        });
        let (metadata, etag) = mock_file_reads(&server, "file-1", "\"file-1-v4\"");
        let client = test_client(&server);

        let patched = client
            .patch_metadata("token", patch_request())
            .await
            .unwrap();
        let trashed = client
            .trash_file(
                "token",
                TrashFileRequest {
                    file_id: "file-1".to_string(),
                    if_match: "\"file-1-v3\"".to_string(),
                    supports_all_drives: true,
                },
            )
            .await
            .unwrap();

        patch.assert();
        trash.assert();
        metadata.assert_hits(2);
        etag.assert_hits(2);
        assert_eq!(patched.etag.as_deref(), Some("\"file-1-v4\""));
        assert_eq!(trashed.etag.as_deref(), Some("\"file-1-v4\""));
    }

    #[tokio::test]
    async fn rejects_invalid_parents_or_mime_type_before_sending() {
        let server = MockServer::start();
        let any = server.mock(|when, then| {
            when.any_request();
            then.status(500);
        });
        let client = test_client(&server);
        let two = vec!["folder-1".to_string(), "folder-2".to_string()];

        for parents in [vec![], two.clone()] {
            let error = client
                .create_file("token", create_file_request(parents.clone()))
                .await
                .unwrap_err();
            assert_eq!(error.code, DriveApiErrorCode::InvalidResponse);
            assert_eq!(error.file_id.as_deref(), Some("reserved-file-1"));
            let error = client
                .update_file("token", update_request(parents))
                .await
                .unwrap_err();
            assert_eq!(error.file_id.as_deref(), Some("file-1"));
        }
        for mime_type in ["application/pdf\r\nX: y", "pdf", "application/"] {
            let mut request = create_file_request(vec!["folder-1".to_string()]);
            request.mime_type = mime_type.to_string();
            let error = client.create_file("token", request).await.unwrap_err();
            assert_eq!(
                error.code,
                DriveApiErrorCode::InvalidResponse,
                "{mime_type:?}"
            );
        }
        any.assert_hits(0);
    }

    #[tokio::test]
    async fn maps_statuses_and_retries_reads_but_not_ambiguous_mutations() {
        use DriveApiErrorCode::*;
        let rate_limited = json!({ "error": { "errors": [{ "reason": "rateLimitExceeded" }] } });
        // (status, body, expected code, retryable, read hits, mutation hits)
        let cases = [
            (401, json!({}), Authorization, false, 1, 1),
            (403, json!({}), Permission, false, 1, 1),
            (403, rate_limited, RateLimited, true, 3, 3),
            (404, json!({}), NotFound, false, 1, 1),
            (409, json!({}), Conflict, false, 1, 1),
            (412, json!({}), Conflict, false, 1, 1),
            (429, json!({}), RateLimited, true, 3, 3),
            (503, json!({}), Server, true, 3, 1),
        ];
        for (status, body, code, retryable, read_hits, mutation_hits) in cases {
            let server = MockServer::start();
            let read = server.mock(|when, then| {
                when.method(GET).path("/drive/v2/files/file-1");
                then.status(status).json_body(body.clone());
            });
            let mutations = server.mock(|when, then| {
                when.method(POST);
                then.status(status).json_body(body.clone());
            });
            let client = test_client(&server);

            let read_error = client.get_file("token", get_request()).await.unwrap_err();
            let folder_error = client
                .create_folder("token", create_folder_request())
                .await
                .unwrap_err();
            let file_error = client
                .create_file("token", create_file_request(vec!["folder-1".to_string()]))
                .await
                .unwrap_err();

            read.assert_hits(read_hits);
            mutations.assert_hits(mutation_hits * 2);
            for error in [read_error, folder_error, file_error] {
                assert_eq!(error.code, code, "{status} {body}");
                assert_eq!(error.status, Some(status));
                assert_eq!(error.retryable, retryable);
            }
        }
    }

    #[tokio::test]
    async fn transport_errors_redact_bearer_tokens_and_custom_bases() {
        let api_base = "http://127.0.0.1:9/private-drive-base";
        let client = DriveClient::with_bases(
            Url::parse(api_base).unwrap(),
            Url::parse("http://127.0.0.1:9/private-upload-base").unwrap(),
        );

        let error = client
            .get_file("secret-bearer-token", get_request())
            .await
            .unwrap_err();

        assert_eq!(error.code, DriveApiErrorCode::Offline);
        assert!(error.retryable);
        assert!(!error.message.contains("secret-bearer-token"));
        assert!(!error.message.contains(api_base));
    }

    #[test]
    fn multipart_boundary_never_appears_in_the_payload() {
        let payload = b"--lotus-drive-boundary-0 lotus-drive-boundary-1";
        let (content_type, _) = multipart_related_body(&json!({}), "application/pdf", payload);
        assert_eq!(
            content_type,
            "multipart/related; boundary=lotus-drive-boundary-2"
        );
    }
}
