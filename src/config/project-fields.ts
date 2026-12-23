/** Project fields that can be set from the app. Ids, delete details and authorship are the system's own. */
export const PROJECT_FIELDS = [
  "name", "customer", "projectType", "description", "startDate", "expectedCompletionDate", "actualCompletionDate",
  "projectManager", "projectEngineer", "assignedTeam", "status", "priority", "budget", "customerGst", "placeOfSupply",
  "location", "latitude", "longitude", "progress", "notes",
] as const;

/** The commercial side and who runs the job: set by the office, not by the project's own manager. */
export const OFFICE_ONLY_PROJECT_FIELDS: readonly string[] = [
  "customer", "budget", "customerGst", "placeOfSupply", "projectManager", "projectEngineer", "assignedTeam",
];
