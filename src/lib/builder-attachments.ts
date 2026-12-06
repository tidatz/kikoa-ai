import {
  attachmentPath, builderAttachmentType, BUILDER_DOCUMENT_BYTE_LIMIT, BUILDER_FOLDER_SCAN_LIMIT,
  BUILDER_IMAGE_BYTE_LIMIT, BUILDER_IMAGE_LIMIT, BUILDER_MEDIA_BYTE_LIMIT, BUILDER_PDF_LIMIT,
  BUILDER_REFERENCE_LIMIT, BUILDER_TOTAL_BYTE_LIMIT,
} from "./attachment-limits.ts";

export type AttachmentSelection = { files: File[]; source: "files" | "folder" | "images" };
export type BuilderAttachment = { key: string; name: string; size: number; type: string; kind: "image" | "pdf" | "text" };
type FileInfo = Pick<BuilderAttachment, "name" | "size" | "type" | "kind">;
const kindOf = (type: string) => type.startsWith("image/") ? "image" : type === "application/pdf" ? "pdf" : "text";

export function describeBuilderFile(file: File, source: AttachmentSelection["source"] = "files"): FileInfo | null {
  const name = attachmentPath((source === "folder" && file.webkitRelativePath) || file.name);
  if (!name) return null;
  const type = builderAttachmentType(name, file.type);
  if (!type) return null;
  return { name, type, kind: kindOf(type), size: file.size };
}

function qualify(selection: AttachmentSelection, existing: FileInfo[]) {
  let bytes = existing.reduce((sum, a) => sum + a.size, 0);
  let media = existing.filter(a => a.kind !== "text").reduce((sum, a) => sum + a.size, 0);
  let images = existing.filter(a => a.kind === "image").length;
  let pdf = existing.filter(a => a.kind === "pdf").length;
  const selected: { file: File; info: FileInfo }[] = [];
  const notes = new Set<string>();
  const seen = new Set(existing.map(a => `${a.name}\0${a.type}\0${a.size}`));
  if (selection.files.length > BUILDER_FOLDER_SCAN_LIMIT) notes.add("Only the first 1,024 entries in this selection were checked.");
  for (const file of selection.files.slice(0, BUILDER_FOLDER_SCAN_LIMIT)) {
    const info = describeBuilderFile(file, selection.source);
    if (!info || (selection.source === "images" && info.kind !== "image")) {
      notes.add("Unsupported, hidden, generated, or sensitive-named files were skipped.");
      continue;
    }
    const { name, size, type, kind } = info;
    const id = `${name}\0${type}\0${size}`;
    if (seen.has(id)) {
      notes.add("Already attached files were skipped.");
      continue;
    }
    if (size === 0 || size > (kind === "image" ? BUILDER_IMAGE_BYTE_LIMIT : BUILDER_DOCUMENT_BYTE_LIMIT)) {
      notes.add("Empty or oversized files were skipped (3 MB per image; 1 MB per other file).");
      continue;
    }
    if (existing.length + selected.length >= BUILDER_REFERENCE_LIMIT) {
      notes.add("Only six files can be attached to one request. Extra files were skipped.");
      break;
    }
    if (kind === "image" && images >= BUILDER_IMAGE_LIMIT || kind === "pdf" && pdf >= BUILDER_PDF_LIMIT) {
      notes.add("Each request supports up to two images and one PDF. Extra media was skipped.");
      continue;
    }
    if (bytes + size > BUILDER_TOTAL_BYTE_LIMIT || (kind !== "text" && media + size > BUILDER_MEDIA_BYTE_LIMIT)) {
      notes.add("The total upload limit is 8 MB, of which images and PDFs can use up to 4 MB.");
      continue;
    }
    bytes += size;
    if (kind !== "text") media += size;
    if (kind === "image") images++;
    if (kind === "pdf") pdf++;
    seen.add(id);
    // The sanitized relative path is the File name, not a property that IndexedDB
    // might discard. Its segments will be revalidated before server storage too.
    const staged = file.name === name && file.type === type ? file : new File([file], name, { type, lastModified: file.lastModified });
    selected.push({ file: staged, info });
  }
  return { selected, notes: [...notes] };
}

export function prepareBuilderAttachments(selection: AttachmentSelection, existingFiles: File[]) {
  const existing = existingFiles.map(f => describeBuilderFile(f)).filter((a): a is FileInfo => !!a);
  const { selected, notes } = qualify(selection, existing);
  return { files: [...existingFiles, ...selected.map(item => item.file)], notes };
}

export async function stageBuilderUploads(
  selection: AttachmentSelection,
  existing: BuilderAttachment[],
  upload: (file: File, relativeName: string) => Promise<BuilderAttachment>,
) {
  const { selected, notes } = qualify(selection, existing);
  const attachments = [...existing];
  for (const { file, info } of selected) {
    try { attachments.push(await upload(file, info.name)); }
    catch (error) { notes.push(`${info.name}: ${error instanceof Error ? error.message : "Upload failed."}`); }
  }
  return { attachments, notes };
}
