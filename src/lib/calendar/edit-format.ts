export interface StudentDescription {
  studentCount: number | null;
  rateOverride?: number;
  ambiguous: boolean;
}

const completeDescription = /^\s*(\d+)\s*(?:\/\s*(\d+(?:\.\d+)?)\s*EUR)?\s*$/i;

export function parseStudentDescription(raw: string | undefined): StudentDescription {
  if (!raw) return { studentCount: null, ambiguous: false };

  const complete = raw.match(completeDescription);
  if (complete) {
    return {
      studentCount: parseInt(complete[1], 10),
      ...(complete[2] === undefined ? {} : { rateOverride: parseFloat(complete[2]) }),
      ambiguous: false,
    };
  }

  const matches = [...raw.matchAll(/(\d+)/g)];
  if (matches.length === 0) return { studentCount: null, ambiguous: false };
  if (matches.length === 1) {
    return {
      studentCount: parseInt(matches[0][1], 10),
      ambiguous: false,
    };
  }
  return { studentCount: null, ambiguous: true };
}
