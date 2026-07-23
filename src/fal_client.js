import { fal } from "@fal-ai/client";

const MODEL_ID = "fal-ai/flux-2/klein/realtime";

// A fal realtime result image arrives as a hosted URL, a base64 string, or raw
// bytes (Uint8Array / number[] / ArrayBuffer). Normalize to a drawable data URI.
export function imageToDataUri(image) {
  if (!image) return null;
  if (image.url) return image.url;
  if (image.content == null) return null;
  const type = image.content_type || "image/jpeg";
  const base64 =
    typeof image.content === "string" ? image.content : bytesToBase64(image.content);
  return `data:${type};base64,${base64}`;
}

function bytesToBase64(content) {
  const bytes = content instanceof Uint8Array ? content : new Uint8Array(content);
  let binary = "";
  const chunk = 0x8000; // encode in chunks so String.fromCharCode.apply won't overflow the stack
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function createFalClient({ onResult, onError, config }) {
  if (config) fal.config(config);

  const connection = fal.realtime.connect(MODEL_ID, {
    onResult: (result) => {
      const uri = imageToDataUri(result?.images?.[0]);
      if (uri) onResult(uri);
    },
    onError: (error) => onError?.(error),
  });

  return {
    send(dataUri, params) {
      connection.send({ image_url: dataUri, image_size: "square", seed: 35, ...params });
    },
    close() {
      connection.close?.();
    },
  };
}
