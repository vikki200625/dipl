import { Site } from "@/server/models/site";
import { Project } from "@/server/models/project";

/**
 * Auto-generates a site ID scoped to its project, e.g. "DIPL-C04-12-S1",
 * "DIPL-C04-12-S2" — the project's own ID plus the Nth site under it.
 *
 * Retries on a rare unique-index collision (two requests for the same
 * project reading the same count before either insert completes).
 */
export async function generateSiteId(projectId: string): Promise<string> {
  const project = await Project.findById(projectId).select("projectId").lean<{ projectId: string }>();
  const prefix = `${project?.projectId ?? "SITE"}-S`;

  for (let attempt = 0; attempt < 5; attempt++) {
    const countForProject = await Site.countDocuments({ project: projectId });
    const candidate = `${prefix}${countForProject + 1 + attempt}`;
    const exists = await Site.exists({ siteId: candidate });
    if (!exists) return candidate;
  }

  return `${prefix}${Date.now().toString().slice(-4)}`;
}
