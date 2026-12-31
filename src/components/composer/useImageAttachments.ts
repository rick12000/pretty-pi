import { useCallback, useEffect, useState } from "react";
import { isSafeRasterImageMimeType } from "@shared/content";
import type { ImageAttachmentInput } from "@shared/contracts";

const MAX_ATTACHMENTS = 16;
const MAX_SINGLE_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 11 * 1024 * 1024;

export function useImageAttachments(sessionId: string | null) {
  const [images, setImages] = useState<ImageAttachmentInput[]>([]);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);

  useEffect(() => {
    setImages([]);
    setAttachmentNotice(null);
  }, [sessionId]);

  const addImageFiles = useCallback(
    async (files: FileList | File[]) => {
      setAttachmentNotice(null);
      const next: ImageAttachmentInput[] = [];
      let totalBytes = images.reduce((sum, img) => sum + Math.floor((img.data.length * 3) / 4), 0);
      let skippedReason: string | null = null;

      for (const file of Array.from(files)) {
        if (!isSafeRasterImageMimeType(file.type)) {
          skippedReason = "Only PNG, JPEG, WebP, and GIF images are supported.";
          continue;
        }
        if (images.length + next.length >= MAX_ATTACHMENTS) {
          skippedReason = `Maximum ${MAX_ATTACHMENTS} image attachments per message.`;
          break;
        }
        if (file.size > MAX_SINGLE_IMAGE_BYTES) {
          skippedReason = `"${file.name}" exceeds the 10 MB image limit.`;
          continue;
        }
        if (totalBytes + file.size > MAX_TOTAL_IMAGE_BYTES) {
          skippedReason = "Combined attachments exceed the 16 MB upload limit.";
          break;
        }
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            const result = String(reader.result || "");
            const comma = result.indexOf(",");
            resolve(comma >= 0 ? result.slice(comma + 1) : result);
          };
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        totalBytes += file.size;
        next.push({ data, mimeType: file.type, name: file.name });
      }
      if (next.length > 0) setImages((prev) => [...prev, ...next]);
      if (skippedReason) setAttachmentNotice(skippedReason);
    },
    [images],
  );

  const removeImage = useCallback((index: number) => {
    setImages((prev) => prev.filter((_, idx) => idx !== index));
  }, []);

  const clearImages = useCallback(() => {
    setImages([]);
    setAttachmentNotice(null);
  }, []);

  return {
    images,
    setImages,
    attachmentNotice,
    setAttachmentNotice,
    addImageFiles,
    removeImage,
    clearImages,
  };
}
