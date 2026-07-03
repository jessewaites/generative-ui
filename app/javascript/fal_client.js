import { fal } from "@fal-ai/client";

const MODEL_ID = "fal-ai/flux-2/klein/realtime";

fal.config({ proxyUrl: "/fal/proxy" });

// A fal realtime result image may arrive as a hosted URL or as raw base64 content.
export function imageToDataUri(image) {
  if (!image) return null;
  if (image.url) return image.url;
  if (image.content) {
    const type = image.content_type || "image/jpeg";
    return `data:${type};base64,${image.content}`;
  }
  return null;
}

export function createFalClient({ onResult, onError }) {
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
