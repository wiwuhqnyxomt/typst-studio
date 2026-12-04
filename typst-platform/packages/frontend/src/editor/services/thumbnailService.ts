/**
 * Service for generating and uploading project thumbnails
 * from the first rendered page of a document.
 */

export interface ThumbnailServiceDeps {
  projectId: string;
  apiBaseUrl: string;
  getAuthToken: () => string | null;
}

/**
 * Generate a SHA256 hash of the image buffer for use as a cache-busting key.
 * This ensures different thumbnails get different URLs.
 */
async function hashImageBuffer(buffer: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(buffer) as BufferSource);
  const hashArray = Array.from(new Uint8Array(digest));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('').substring(0, 16);
}

/**
 * Convert a canvas to PNG and upload as a project thumbnail.
 * Returns the thumbnail ID on success, null on failure.
 */
export async function uploadCanvasAsThumbnail(
  canvas: HTMLCanvasElement | null,
  deps: ThumbnailServiceDeps
): Promise<string | null> {
  if (!canvas) return null;

  try {
    // Convert canvas to PNG blob
    return new Promise<string | null>((resolve) => {
      canvas.toBlob(async (blob) => {
        if (!blob) {
          resolve(null);
          return;
        }

        try {
          const buffer = new Uint8Array(await blob.arrayBuffer());
          const hash = await hashImageBuffer(buffer);
          const url = `${deps.apiBaseUrl}/v1/projects/${deps.projectId}/thumb/${hash}`;
          
          const response = await fetch(url, {
            method: 'PUT',
            body: buffer,
            headers: {
              'Content-Type': 'image/png',
              ...(deps.getAuthToken() ? { 'Authorization': `Bearer ${deps.getAuthToken()}` } : {}),
            },
          });

          if (response.ok) {
            resolve(`${deps.projectId}/${hash}`);
          } else {
            console.warn(`Failed to upload thumbnail: ${response.status}`);
            resolve(null);
          }
        } catch (err) {
          console.warn('Failed to upload thumbnail:', err);
          resolve(null);
        }
      }, 'image/png');
    });
  } catch (err) {
    console.warn('Failed to generate thumbnail:', err);
    return null;
  }
}

/**
 * Debounced thumbnail upload to avoid uploading on every small change.
 * Only uploads if enough time (debounceMs) has passed since last compile.
 */
export function createDebouncedThumbnailUploader(deps: ThumbnailServiceDeps, debounceMs = 2000) {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let lastUploadTime = 0;

  return {
    scheduleUpload(canvas: HTMLCanvasElement | null) {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }

      const timeSinceLastUpload = Date.now() - lastUploadTime;
      const delay = Math.max(0, debounceMs - timeSinceLastUpload);

      timeoutId = setTimeout(async () => {
        timeoutId = null;
        lastUploadTime = Date.now();
        await uploadCanvasAsThumbnail(canvas, deps);
      }, delay);
    },

    cancel() {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
    },
  };
}
