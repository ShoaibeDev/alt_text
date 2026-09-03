import prisma from "../db.server";
import type { AltTextTone } from "./tone-options";
import type { AltTextLanguage } from "./language-options";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export const DEFAULT_SETTINGS = {
  defaultLanguage: "en" as AltTextLanguage,
  tone: "professional" as AltTextTone,
  contentCategory: "general",
  brandDescription: null as string | null,
  includeBrandName: false,
  targetKeywords: null as string | null,
  forbiddenWords: null as string | null,
  autoGenerateOnSync: false,
  autoSyncProducts: true,
  autoSyncOtherImages: false,
  lastAutoSyncAt: null as Date | null,
  altTextLength: "balanced",
  brandNameUsage: "relevant",
  mentionColors: true,
  mentionMaterials: true,
  includeVisibleText: true,
  avoidGenericPhrases: true,
  approvalMode: "automatic",
  maxAutoImages: 25,
  creditWarningThreshold: 5,
  aiProvider: "gemini",
  aiModel: "gemini-3.5-flash-lite",
  aiApiKeyEncrypted: null as string | null,
  openaiApiKeyEncrypted: null as string | null,
  openaiModel: "gpt-5.6-luna",
  anthropicApiKeyEncrypted: null as string | null,
  anthropicModel: "claude-sonnet-5",
};

function encryptionKey() {
  const secret = process.env.APP_ENCRYPTION_KEY || process.env.SHOPIFY_API_SECRET;
  if (!secret) throw new Error("APP_ENCRYPTION_KEY or SHOPIFY_API_SECRET is required to encrypt merchant API keys.");
  return createHash("sha256").update(secret).digest();
}

export function encryptApiKey(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}.${tag.toString("base64")}.${encrypted.toString("base64")}`;
}

function decryptApiKey(value: string): string {
  const [ivValue, tagValue, encryptedValue] = value.split(".");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivValue, "base64"));
  decipher.setAuthTag(Buffer.from(tagValue, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(encryptedValue, "base64")), decipher.final()]).toString("utf8");
}

export function resolveAiConfig(settings: {
  aiProvider?: string | null;
  aiApiKeyEncrypted?: string | null;
  aiModel?: string | null;
  openaiApiKeyEncrypted?: string | null;
  openaiModel?: string | null;
  anthropicApiKeyEncrypted?: string | null;
  anthropicModel?: string | null;
}) {
  const provider = settings.aiProvider === "openai" || settings.aiProvider === "anthropic" ? settings.aiProvider : "gemini";
  const encryptedKey = provider === "openai" ? settings.openaiApiKeyEncrypted : provider === "anthropic" ? settings.anthropicApiKeyEncrypted : settings.aiApiKeyEncrypted;
  let apiKey: string | undefined;
  if (encryptedKey) {
    try {
      apiKey = decryptApiKey(encryptedKey);
    } catch (error) {
      console.error(`[settings] Could not decrypt merchant ${provider} key:`, error);
    }
  }
  const fallbackModel = provider === "openai" ? "gpt-5.6-luna" : provider === "anthropic" ? "claude-sonnet-5" : "gemini-3.5-flash-lite";
  const requestedModel = provider === "openai" ? settings.openaiModel : provider === "anthropic" ? settings.anthropicModel : settings.aiModel;
  const model = requestedModel && /^[a-zA-Z0-9._-]+$/.test(requestedModel) ? requestedModel : fallbackModel;
  return { provider, apiKey, model };
}

export async function getAppSettings(shop: string) {
  const existing = await prisma.appSettings.findUnique({ where: { shop } });
  return existing ?? { id: "", shop, ...DEFAULT_SETTINGS, updatedAt: new Date() };
}

export async function updateAppSettings(
  shop: string,
  input: Partial<typeof DEFAULT_SETTINGS>,
) {
  return prisma.appSettings.upsert({
    where: { shop },
    create: { shop, ...DEFAULT_SETTINGS, ...input },
    update: input,
  });
}
