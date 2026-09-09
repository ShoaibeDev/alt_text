import type { AltTextTone } from "./tone-options";
import { LANGUAGE_OPTIONS, type AltTextLanguage } from "./language-options";

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_OPENAI_MODEL = "gpt-5.6-luna";
const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5";
const REQUEST_TIMEOUT_MS = 30000;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const GEMINI_IMAGE_WIDTH = 768;

const LANGUAGE_NAMES: Record<string, string> = Object.fromEntries(
  LANGUAGE_OPTIONS.map((option) => [option.value, option.label]),
);

/** Free, no-AI fallback: combines product fields into simple alt text. */
export function generateTemplateAltText(input: {
  productTitle?: string | null;
  productHandle?: string | null;
  productVendor?: string | null;
  variantLabel?: string | null;
  position?: number | null;
  targetKeywords?: string | null;
  template?: string | null;
}): { altText: string } {
  if (input.template?.trim()) {
    const altText = input.template
      .slice(0, 500)
      .replaceAll("{{title}}", input.productTitle?.trim() || "")
      .replaceAll("{{handle}}", input.productHandle?.trim() || "")
      .replaceAll("{{vendor}}", input.productVendor?.trim() || "")
      .replaceAll("{{variant}}", input.variantLabel?.trim() || "")
      // The first image is the main shot, so only extra images get "view N".
      .replaceAll("{{position}}", input.position && input.position > 1 ? `view ${input.position}` : "")
      .replace(/\s+/g, " ")
      .replace(/(?:\s*—\s*){2,}/g, " — ")
      .replace(/^\s*—\s*|\s*—\s*$/g, "")
      .trim();
    if (altText) return { altText };
  }
  const parts = [input.productTitle?.trim(), input.productVendor?.trim()].filter(Boolean);
  const keyword = input.targetKeywords?.split(",")[0]?.trim();
  if (keyword) parts.push(keyword);
  return { altText: parts.join(" — ") || "Product photo" };
}

function buildPrompt(input: {
  productTitle?: string | null;
  tone: AltTextTone;
  language: AltTextLanguage;
  brandDescription?: string | null;
  includeBrandName: boolean;
  targetKeywords?: string | null;
  forbiddenWords?: string | null;
  altTextLength?: string;
  brandNameUsage?: string;
  mentionColors?: boolean;
  mentionMaterials?: boolean;
  includeVisibleText?: boolean;
  avoidGenericPhrases?: boolean;
  contentCategory?: string;
}): string {
  const languageName = LANGUAGE_NAMES[input.language] ?? input.language;
  const lines: string[] = [
    "You are an accessibility and SEO expert writing image alt text for a Shopify store.",
    "Look at the image and describe what it shows, concisely and accurately.",
  ];

  if (input.productTitle) lines.push(`The image belongs to this product: "${input.productTitle}".`);
  if (input.contentCategory === "adult") lines.push("The catalog contains adult products; describe visible subjects accurately and neutrally.");
  if ((input.includeBrandName || input.brandNameUsage === "always") && input.brandDescription?.trim()) {
    lines.push(`Brand context: ${input.brandDescription.trim().slice(0, 300)}`);
  }

  lines.push(
    "",
    "Requirements:",
    `- Write entirely in ${languageName}.`,
    `- Tone: ${input.tone}.`,
    input.altTextLength === "short"
      ? "- Keep it short: 8 to 70 characters, one sentence, no trailing period."
      : input.altTextLength === "detailed"
        ? "- Be detailed but concise: 70 to 160 characters, one sentence, no trailing period."
        : "- 8 to 125 characters, one sentence, no trailing period.",
    "- Describe the actual visual content — do not invent details you can't see.",
    "- Do not start with \"Image of\" or \"Picture of\".",
  );

  if (input.brandNameUsage === "never") lines.push("- Never include the brand name.");
  if (input.brandNameUsage === "relevant") lines.push("- Include the brand name only when it is useful and natural.");
  if (input.mentionColors !== false) lines.push("- Mention prominent colors when they help distinguish the product.");
  if (input.mentionMaterials !== false) lines.push("- Mention visible materials when they can be identified confidently.");
  if (input.includeVisibleText !== false) lines.push("- Include important visible words or lettering when relevant.");
  if (input.avoidGenericPhrases !== false) lines.push("- Avoid vague marketing phrases and generic filler.");

  if (input.targetKeywords?.trim()) {
    lines.push(`- Naturally include these keywords where relevant: ${input.targetKeywords.trim()}.`);
  }
  if (input.forbiddenWords?.trim()) {
    lines.push(`- Never use these words: ${input.forbiddenWords.trim()}.`);
  }

  lines.push(`- Respond with ONLY a JSON object of the exact shape: {"altText": "..."}`);

  return lines.join("\n");
}

async function fetchImageAsBase64(imageUrl: string): Promise<{ base64: string; mimeType: string } | null> {
  try {
    // Shopify's CDN supports on-the-fly resizing. A 1024px image preserves
    // enough visual detail for alt text while avoiding slow multi-megabyte
    // uploads to Gemini.
    const optimizedUrl = new URL(imageUrl);
    if (optimizedUrl.hostname.endsWith("cdn.shopify.com")) {
      optimizedUrl.searchParams.set("width", String(GEMINI_IMAGE_WIDTH));
    }

    const response = await fetch(optimizedUrl.toString());
    if (!response.ok) {
      console.error(`[alt-text-generator] Failed to fetch image ${imageUrl}: ${response.status}`);
      return null;
    }
    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (contentLength > MAX_IMAGE_BYTES) {
      console.error(`[alt-text-generator] Image too large: ${imageUrl}`);
      return null;
    }
    const mimeType = response.headers.get("content-type") || "image/jpeg";
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_IMAGE_BYTES) {
      console.error(`[alt-text-generator] Image too large after download: ${imageUrl}`);
      return null;
    }
    const base64 = Buffer.from(buffer).toString("base64");
    return { base64, mimeType };
  } catch (error) {
    console.error(`[alt-text-generator] Error fetching image ${imageUrl}:`, error);
    return null;
  }
}

export async function generateAltText(input: {
  imageUrl: string;
  productTitle?: string | null;
  tone: AltTextTone;
  language: AltTextLanguage;
  brandDescription?: string | null;
  includeBrandName: boolean;
  targetKeywords?: string | null;
  forbiddenWords?: string | null;
  altTextLength?: string;
  brandNameUsage?: string;
  mentionColors?: boolean;
  mentionMaterials?: boolean;
  includeVisibleText?: boolean;
  avoidGenericPhrases?: boolean;
  contentCategory?: string;
  provider?: string;
  apiKey?: string;
  model?: string;
}): Promise<{ altText: string } | null> {
  const provider = input.provider === "openai" || input.provider === "anthropic" ? input.provider : "gemini";
  const apiKey = input.apiKey;
  if (!apiKey) return null;
  const fallbackModel = provider === "openai" ? DEFAULT_OPENAI_MODEL : provider === "anthropic" ? DEFAULT_ANTHROPIC_MODEL : DEFAULT_GEMINI_MODEL;
  const model = input.model && /^[a-zA-Z0-9._-]+$/.test(input.model) ? input.model : fallbackModel;

  const image = await fetchImageAsBase64(input.imageUrl);
  if (!image) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const prompt = buildPrompt(input);
    const request = provider === "openai"
      ? {
          url: "https://api.openai.com/v1/responses",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
          body: {
            model,
            store: false,
            max_output_tokens: 200,
            input: [{ role: "user", content: [
              { type: "input_text", text: prompt },
              { type: "input_image", image_url: `data:${image.mimeType};base64,${image.base64}` },
            ] }],
          },
        }
      : provider === "anthropic"
        ? {
            url: "https://api.anthropic.com/v1/messages",
            headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
            body: {
              model,
              max_tokens: 200,
              messages: [{ role: "user", content: [
                { type: "image", source: { type: "base64", media_type: image.mimeType, data: image.base64 } },
                { type: "text", text: prompt },
              ] }],
            },
          }
        : {
            url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
            headers: { "Content-Type": "application/json" },
            body: {
              contents: [{ parts: [
                { text: prompt },
                { inlineData: { mimeType: image.mimeType, data: image.base64 } },
              ] }],
              generationConfig: { responseMimeType: "application/json", maxOutputTokens: 200, thinkingConfig: { thinkingLevel: "minimal" } },
            },
          };

    const response = await fetch(request.url, {
      method: "POST",
      headers: Object.fromEntries(
        Object.entries(request.headers).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      ),
      signal: controller.signal,
      body: JSON.stringify(request.body),
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => "");
      console.error(`[alt-text-generator] ${provider} request failed: ${response.status} ${response.statusText} — ${errorBody}`);
      return null;
    }

    const data = await response.json();
    const text: string | undefined = provider === "openai"
      ? data?.output_text ?? data?.output?.flatMap((item: { content?: Array<{ text?: string }> }) => item.content ?? []).find((item: { text?: string }) => item.text)?.text
      : provider === "anthropic"
        ? data?.content?.find((item: { type?: string }) => item.type === "text")?.text
        : data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) {
      console.error(`[alt-text-generator] ${provider} response had no text: ${JSON.stringify(data)}`);
      return null;
    }

    const cleanedText = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
    const jsonText = cleanedText.match(/\{[\s\S]*\}/)?.[0] ?? cleanedText;
    const parsed = JSON.parse(jsonText);
    const altText = typeof parsed?.altText === "string" ? parsed.altText.trim() : "";
    if (!altText) {
      console.error(`[alt-text-generator] ${provider} JSON missing altText: ${text}`);
      return null;
    }

    return { altText };
  } catch (error) {
    console.error(`[alt-text-generator] ${provider} call threw:`, error);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
