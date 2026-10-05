use super::client::DriveClient;
use super::models::{
    CreateFileRequest, CreateFolderRequest, DownloadFileRequest, DriveApiError, DriveDownload,
    DriveFileDto, DriveListPage, GenerateFileIdsRequest, GetFileRequest, ListFilesRequest,
    ListSharedDrivesRequest, PatchMetadataRequest, SharedDriveDto, UpdateFileRequest,
};

#[tauri::command]
pub async fn list_shared_drives(
    client: tauri::State<'_, DriveClient>,
    access_token: String,
    request: ListSharedDrivesRequest,
) -> Result<DriveListPage<SharedDriveDto>, DriveApiError> {
    client.list_shared_drives(&access_token, request).await
}

#[tauri::command]
pub async fn list_files(
    client: tauri::State<'_, DriveClient>,
    access_token: String,
    request: ListFilesRequest,
) -> Result<DriveListPage<DriveFileDto>, DriveApiError> {
    client.list_files(&access_token, request).await
}

#[tauri::command]
pub async fn get_file(
    client: tauri::State<'_, DriveClient>,
    access_token: String,
    request: GetFileRequest,
) -> Result<DriveFileDto, DriveApiError> {
    client.get_file(&access_token, request).await
}

#[tauri::command]
pub async fn download_file(
    client: tauri::State<'_, DriveClient>,
    access_token: String,
    request: DownloadFileRequest,
) -> Result<DriveDownload, DriveApiError> {
    client.download_file(&access_token, request).await
}

#[tauri::command]
pub async fn generate_file_ids(
    client: tauri::State<'_, DriveClient>,
    access_token: String,
    request: GenerateFileIdsRequest,
) -> Result<Vec<String>, DriveApiError> {
    client.generate_file_ids(&access_token, request).await
}

#[tauri::command]
pub async fn create_folder(
    client: tauri::State<'_, DriveClient>,
    access_token: String,
    request: CreateFolderRequest,
) -> Result<DriveFileDto, DriveApiError> {
    client.create_folder(&access_token, request).await
}

#[tauri::command]
pub async fn create_file(
    client: tauri::State<'_, DriveClient>,
    access_token: String,
    request: CreateFileRequest,
) -> Result<DriveFileDto, DriveApiError> {
    client.create_file(&access_token, request).await
}

#[tauri::command]
pub async fn update_file(
    client: tauri::State<'_, DriveClient>,
    access_token: String,
    request: UpdateFileRequest,
) -> Result<DriveFileDto, DriveApiError> {
    client.update_file(&access_token, request).await
}

#[tauri::command]
pub async fn patch_metadata(
    client: tauri::State<'_, DriveClient>,
    access_token: String,
    request: PatchMetadataRequest,
) -> Result<DriveFileDto, DriveApiError> {
    client.patch_metadata(&access_token, request).await
}
