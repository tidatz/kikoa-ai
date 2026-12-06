import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { FileUp, FolderOpen, ImagePlus, Plus } from "lucide-react";
import { api } from "../lib/api";
import { BUILDER_FOLDER_SCAN_LIMIT, BUILDER_IMAGE_ACCEPT, BUILDER_UPLOAD_ACCEPT } from "../lib/attachment-limits";
import { stageBuilderUploads, type AttachmentSelection, type BuilderAttachment } from "../lib/builder-attachments";

export { prepareBuilderAttachments, type AttachmentSelection, type BuilderAttachment } from "../lib/builder-attachments";

export function uploadBuilderAttachments(selection: AttachmentSelection, existing: BuilderAttachment[] = []) {
  return stageBuilderUploads(selection, existing, api.upload);
}

type Props = {
  disabled?: boolean;
  onSelect: (selection: AttachmentSelection) => void | Promise<void>;
  className?: string;
  wrapperClassName?: string;
};

export default function AttachmentPicker({ disabled, onSelect, className, wrapperClassName }: Props) {
  const [open, setOpen] = useState(false);
  const [folders, setFolders] = useState(true);
  const scope = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const images = useRef<HTMLInputElement>(null);
  useEffect(() => { setFolders(!!folder.current && "webkitdirectory" in folder.current); }, []);
  useEffect(() => {
    if (disabled) setOpen(false);
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!scope.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, disabled]);
  function choose(input: HTMLInputElement | null) {
    setOpen(false);
    input?.click();
    trigger.current?.focus();
  }
  function changed(source: AttachmentSelection["source"], event: ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files;
    const selected: File[] = [];
    if (picked) for (let i = 0; i < Math.min(picked.length, BUILDER_FOLDER_SCAN_LIMIT + 1); i++) {
      const file = picked.item(i);
      if (file) selected.push(file);
    }
    event.target.value = "";
    if (selected.length) void onSelect({ files: selected, source });
  }
  return <div ref={scope} className={`relative shrink-0 ${wrapperClassName ?? ""}`} onKeyDown={event => {
    if (event.key === "Escape" && open) { event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
  }}>
    <button ref={trigger} type="button" className={className ?? "grid size-10 place-items-center rounded-full border border-line text-fg hover:bg-white/10"} disabled={disabled} onClick={() => setOpen(value => !value)}
      aria-expanded={open} aria-label="Add attachments" title="Add attachments"><Plus aria-hidden="true" size={18} /></button>
    {open && !disabled && <div role="group" aria-label="Attachment options"
      className="absolute bottom-full left-0 z-40 mb-2 grid w-48 gap-0.5 rounded-xl border border-line bg-[#111827] p-1.5 text-sm text-white shadow-xl">
      <button type="button" className="flex min-h-10 items-center gap-2.5 rounded-lg px-3 text-left hover:bg-white/10" onClick={() => choose(files.current)}><FileUp size={16} aria-hidden="true" />Files</button>
      <button type="button" className="flex min-h-10 items-center gap-2.5 rounded-lg px-3 text-left hover:bg-white/10 disabled:opacity-50" disabled={!folders} title={folders ? undefined : "This browser doesn’t support selecting folders. Choose Files instead."} onClick={() => choose(folder.current)}><FolderOpen size={16} aria-hidden="true" />Folder</button>
      <button type="button" className="flex min-h-10 items-center gap-2.5 rounded-lg px-3 text-left hover:bg-white/10" onClick={() => choose(images.current)}><ImagePlus size={16} aria-hidden="true" />Images</button>
    </div>}
    <input ref={files} hidden type="file" aria-label="Select files" accept={BUILDER_UPLOAD_ACCEPT} multiple onChange={event => changed("files", event)} />
    <input ref={folder} hidden type="file" aria-label="Select a folder" {...{ webkitdirectory: "" }} multiple onChange={event => changed("folder", event)} />
    <input ref={images} hidden type="file" aria-label="Select images" accept={BUILDER_IMAGE_ACCEPT} multiple onChange={event => changed("images", event)} />
  </div>;
}
