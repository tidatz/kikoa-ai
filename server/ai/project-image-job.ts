import OpenAI from "openai";
import { and, eq, sql } from "drizzle-orm";
import { jobRuns, projectFiles } from "../../db/schema.ts";
import { projectFor } from "../access.ts";
import { asUser } from "../db.ts";
import { applyOps, createCheckpoint } from "../engine/files.ts";
import { setStage, type JobRow } from "../jobs.ts";
import { getSetting } from "../settings.ts";
import { createProjectImage, IMAGE_FORMATS, imageDownload, imagePath, imagePilotSlot, supportedImageProject, type ImageShape } from "./project-image.ts";

export async function runProjectImage(job: JobRow) {
  const id = job.projectId;
  if (!id || job.kind !== "project_image" || job.coinsReserved !== 0) throw Error("Invalid image job.");
  const data = job.input as { prompt?: unknown; shape?: unknown; slot?: unknown; origin?: unknown };
  const approvedOrigin = typeof data.origin === "string" ? data.origin : "";
  const slot = imagePilotSlot(job.userId, id, approvedOrigin);
  if (!slot || data.slot !== slot || typeof data.prompt !== "string" || data.prompt.trim().length < 8 || data.prompt.length > 1000
    || typeof data.shape !== "string" || !Object.hasOwn(IMAGE_FORMATS, data.shape)) throw Error("Image pilot is not enabled for this project.");
  const path = imagePath(job.id);
  const existing = await asUser(job.userId, async tx => {
    const { project } = await projectFor(tx, job.userId, id, "admin");
    if (project.ownerId !== job.userId || !supportedImageProject(project.techProfile)) throw Error("Image pilot is not available for this project.");
    const [file] = await tx.select({ content: projectFiles.content }).from(projectFiles).where(and(eq(projectFiles.projectId, id), eq(projectFiles.path, path)));
    return file?.content;
  });
  if (existing && imageDownload(existing)) return { path };
  if (job.attempts !== 1) throw Error("An earlier image attempt did not complete. It will not be retried automatically.");
  await setStage(job.id, "generating_image", 20, "Generating one image");
  const client = new OpenAI({ apiKey: process.env.KIKOA_IMAGE_OPENAI_KEY!, baseURL: "https://api.openai.com/v1", maxRetries: 0, timeout: 100_000 });
  const content = await createProjectImage(params => client.images.generate(params), data.prompt, data.shape as ImageShape);
  const limits = await getSetting("ai.limits");
  await asUser(job.userId, async tx => {
    const { project } = await projectFor(tx, job.userId, id, "admin");
    if (project.ownerId !== job.userId || !supportedImageProject(project.techProfile) || imagePilotSlot(job.userId, id, approvedOrigin) !== slot)
      throw Error("Image pilot access changed. No image was saved.");
    await tx.execute(sql`select id from projects where id=${id} for update`);
    const [current] = await tx.select({ status: jobRuns.status, attempts: jobRuns.attempts }).from(jobRuns).where(eq(jobRuns.id, job.id)).for("update");
    if (current?.status !== "running" || current.attempts !== job.attempts) throw Error("Image job is no longer active.");
    const [file] = await tx.select({ id: projectFiles.id }).from(projectFiles).where(and(eq(projectFiles.projectId, id), eq(projectFiles.path, path)));
    if (file) throw Error("Image path already exists; no file was replaced.");
    await applyOps(tx, id, [{ op: "write", path, content }], { maxFiles: limits.maxFilesPerProject, maxBytes: limits.maxProjectBytes }, { requireAll: true });
    await createCheckpoint(tx, id, "Added generated image", job.id);
  });
  return { path };
}
