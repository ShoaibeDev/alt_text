/* eslint-disable @typescript-eslint/no-unused-vars --
   The AI connection panel is commented out while the app runs the manual
   (template) flow. Its helpers stay so restoring it is a one-block change. */

import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useEffect, useState } from "react";
import { Form, useActionData, useFetcher, useLoaderData, useNavigation } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { Card } from "../components/Card";
import { AppButton } from "../components/AppButton";
import { SearchableSelect } from "../components/SearchableSelect";
import { encryptApiKey, getAppSettings, updateAppSettings } from "../lib/settings.server";
import { getBillingAccount, canUseBrandVoice, canUseCustomAi } from "../lib/billing.server";
import { TONE_OPTIONS, type AltTextTone } from "../lib/tone-options";
import { LANGUAGE_OPTIONS } from "../lib/language-options";

const SAVED_KEY_MASK = "••••••••••••••••";
const GEMINI_MODELS = [
  ["gemini-3.8-flash", "Gemini 3.8 Flash"],
  ["gemini-3.7-flash", "Gemini 3.7 Flash"],
  ["gemini-3.6-flash", "Gemini 3.6 Flash"],
  ["gemini-3.5-flash", "Gemini 3.5 Flash"],
  ["gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite"],
] as const;
const OPENAI_MODELS = [
  ["gpt-5.6-sol", "GPT-5.6 Sol"],
  ["gpt-5.6-terra", "GPT-5.6 Terra"],
  ["gpt-5.6-luna", "GPT-5.6 Luna"],
  ["gpt-5.2", "GPT-5.2"],
  ["gpt-5.1", "GPT-5.1"],
] as const;
const ANTHROPIC_MODELS = [
  ["claude-fable-5-1", "Claude Fable 5.1"],
  ["claude-fable-5", "Claude Fable 5"],
  ["claude-opus-5", "Claude Opus 5"],
  ["claude-sonnet-5", "Claude Sonnet 5"],
  ["claude-opus-4-8", "Claude Opus 4.8"],
] as const;

type BrandVoiceDraft = {
  defaultLanguage: string;
  tone: string;
  contentCategory: string;
  brandDescription: string;
  includeBrandName: boolean;
  targetKeywords: string;
  forbiddenWords: string;
};

type SyncSettingsDraft = {
  autoSyncProducts: boolean;
  autoSyncOtherImages: boolean;
};

function setFormFlag(event: Event, name: string, value: boolean) {
  const form = (event.currentTarget as HTMLElement).closest("form");
  const input = form?.querySelector<HTMLInputElement>(`input[name="${name}"]`);
  if (input) input.value = String(value);
}

function encryptedKeyLength(value: string | null | undefined) {
  if (!value) return 0;
  try {
    const encoded = value.split(".")[2] ?? "";
    const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
    return Math.floor((encoded.length * 3) / 4) - padding;
  } catch {
    return 0;
  }
}

function ApiKeyField({ id, name, label, hasSavedKey, savedKeyLength, placeholder }: {
  id: string;
  name: string;
  label: string;
  hasSavedKey: boolean;
  savedKeyLength: number;
  placeholder: string;
}) {
  const [visible, setVisible] = useState(false);
  const [value, setValue] = useState(hasSavedKey ? "•".repeat(savedKeyLength || SAVED_KEY_MASK.length) : "");

  return (
    <div className="app-secret-field">
      <label htmlFor={id}>{hasSavedKey ? `Saved ${label}` : label}</label>
      <div className="app-secret-field__control">
        <input
          id={id}
          name={name}
          type={visible ? "text" : "password"}
          value={value}
          onChange={(event) => setValue(event.currentTarget.value)}
          placeholder={placeholder}
          autoComplete="new-password"
          disabled={hasSavedKey}
        />
        {!hasSavedKey ? (
          <button
            type="button"
            className="app-secret-field__toggle"
            onClick={() => setVisible((current) => !current)}
            aria-label={visible ? "Hide API key" : "Show API key"}
            title={visible ? "Hide API key" : "Show API key"}
          >
            <s-icon type={visible ? "hide" : "view"} />
          </button>
        ) : null}
      </div>
      {hasSavedKey ? <small className="app-ai-key-saved">This key is saved securely. Reset the connection to enter a different key.</small> : null}
    </div>
  );
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const settings = await getAppSettings(session.shop);
  const billing = await getBillingAccount(session.shop);
  const { aiApiKeyEncrypted, openaiApiKeyEncrypted, anthropicApiKeyEncrypted, ...safeSettings } = settings;
  return {
    settings: safeSettings,
    billing,
    hasCustomApiKeys: {
      gemini: Boolean(aiApiKeyEncrypted),
      openai: Boolean(openaiApiKeyEncrypted),
      anthropic: Boolean(anthropicApiKeyEncrypted),
    },
    savedApiKeyLengths: {
      gemini: encryptedKeyLength(aiApiKeyEncrypted),
      openai: encryptedKeyLength(openaiApiKeyEncrypted),
      anthropic: encryptedKeyLength(anthropicApiKeyEncrypted),
    },
    canEditBrandVoice: canUseBrandVoice(billing.planTier),
    canManageAi: canUseCustomAi(billing.planTier),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = formData.get("intent");

  if (formData.get("resetAi") === "true") {
    const billing = await getBillingAccount(session.shop);
    if (!canUseCustomAi(billing.planTier)) return { error: "growth_plan_required" };
    const requestedProvider = String(formData.get("aiProvider") ?? "gemini");
    const aiProvider = requestedProvider === "openai" || requestedProvider === "anthropic" ? requestedProvider : "gemini";
    await updateAppSettings(session.shop, aiProvider === "openai"
      ? { openaiApiKeyEncrypted: null }
      : aiProvider === "anthropic"
        ? { anthropicApiKeyEncrypted: null }
        : { aiApiKeyEncrypted: null });
    return { resetAiConnection: true };
  }

  if (formData.get("resetBrand") === "true") {
    await updateAppSettings(session.shop, {
      defaultLanguage: "en",
      tone: "professional",
      contentCategory: "general",
      brandDescription: null,
      includeBrandName: false,
      targetKeywords: null,
      forbiddenWords: null,
    });
    return { resetBrand: true };
  }

  if (formData.get("resetSync") === "true") {
    // Reset means "turn auto-sync fully off", not "restore the install default"
    // (which enables product sync and surprises merchants after a reload).
    await updateAppSettings(session.shop, {
      autoSyncProducts: false,
      autoSyncOtherImages: false,
    });
    return { resetSyncSettings: true };
  }

  if (formData.get("removeAutomation") === "true") {
    await updateAppSettings(session.shop, { autoGenerateOnSync: false });
    return { removedAutomation: true };
  }

  if (intent === "save-ai") {
    const billing = await getBillingAccount(session.shop);
    if (!canUseCustomAi(billing.planTier)) return { error: "growth_plan_required" };
    const currentSettings = await getAppSettings(session.shop);
    const requestedProvider = String(formData.get("aiProvider") ?? "gemini");
    const aiProvider = requestedProvider === "openai" || requestedProvider === "anthropic" ? requestedProvider : "gemini";
    const validModel = (name: string, fallback: string) => /^[a-zA-Z0-9._-]+$/.test(name) ? name : fallback;
    if (aiProvider === "openai") {
      const apiKey = String(formData.get("openaiApiKey") ?? "").trim();
      await updateAppSettings(session.shop, {
        aiProvider,
        openaiModel: validModel(String(formData.get("openaiModel") ?? ""), currentSettings.openaiModel),
        ...(apiKey && apiKey !== SAVED_KEY_MASK ? { openaiApiKeyEncrypted: encryptApiKey(apiKey) } : {}),
      });
    } else if (aiProvider === "anthropic") {
      const apiKey = String(formData.get("anthropicApiKey") ?? "").trim();
      await updateAppSettings(session.shop, {
        aiProvider,
        anthropicModel: validModel(String(formData.get("anthropicModel") ?? ""), currentSettings.anthropicModel),
        ...(apiKey && apiKey !== SAVED_KEY_MASK ? { anthropicApiKeyEncrypted: encryptApiKey(apiKey) } : {}),
      });
    } else {
      const apiKey = String(formData.get("geminiApiKey") ?? "").trim();
      await updateAppSettings(session.shop, {
        aiProvider,
        aiModel: validModel(String(formData.get("geminiModel") ?? ""), currentSettings.aiModel),
        ...(apiKey && apiKey !== SAVED_KEY_MASK ? { aiApiKeyEncrypted: encryptApiKey(apiKey) } : {}),
      });
    }
    return { savedAiConnection: true };
  }

  if (intent === "save-sync") {
    await updateAppSettings(session.shop, {
      autoSyncProducts: formData.get("autoSyncProducts") === "true",
      autoSyncOtherImages: formData.get("autoSyncOtherImages") === "true",
    });
    return { savedSyncSettings: true };
  }

  const billing = await getBillingAccount(session.shop);
  if (!canUseBrandVoice(billing.planTier)) return { error: "upgrade_required" };

  if (intent === "save-automation") {
    await updateAppSettings(session.shop, {
      autoGenerateOnSync: formData.get("autoGenerateOnSync") === "true",
    });
    return { savedAutomation: true };
  }

  if (intent === "remove-automation") {
    await updateAppSettings(session.shop, {
      autoGenerateOnSync: false,
    });
    return null;
  }

  if (intent === "reset-brand") {
    await updateAppSettings(session.shop, {
      defaultLanguage: "en",
      tone: "professional",
      contentCategory: "general",
      brandDescription: null,
      includeBrandName: false,
      targetKeywords: null,
      forbiddenWords: null,
    });
    return null;
  }

  await updateAppSettings(session.shop, {
    defaultLanguage: String(formData.get("defaultLanguage") ?? "en"),
    tone: String(formData.get("tone") ?? "professional") as AltTextTone,
    contentCategory: String(formData.get("contentCategory") ?? "general"),
    brandDescription: String(formData.get("brandDescription") ?? "").trim() || null,
    includeBrandName: formData.get("includeBrandName") === "true",
    targetKeywords: String(formData.get("targetKeywords") ?? "").trim() || null,
    forbiddenWords: String(formData.get("forbiddenWords") ?? "").trim() || null,
  });

  return { savedBrand: true };
};

export default function Settings() {
  const { settings, hasCustomApiKeys, savedApiKeyLengths, canEditBrandVoice } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const resetAiFetcher = useFetcher();
  const resetAutomationFetcher = useFetcher<typeof action>();
  const resetBrandFetcher = useFetcher<typeof action>();
  const resetSyncFetcher = useFetcher<typeof action>();
  // "Saved" is a short confirmation after an actual save — never the resting
  // state of a freshly loaded form.
  const [brandJustSaved, setBrandJustSaved] = useState(false);
  const [syncJustSaved, setSyncJustSaved] = useState(false);
  const [automationJustSaved, setAutomationJustSaved] = useState(false);
  const [brandVoiceDraft, setBrandVoiceDraft] = useState<BrandVoiceDraft>({
    defaultLanguage: settings.defaultLanguage,
    tone: settings.tone,
    contentCategory: settings.contentCategory,
    brandDescription: settings.brandDescription ?? "",
    includeBrandName: settings.includeBrandName,
    targetKeywords: settings.targetKeywords ?? "",
    forbiddenWords: settings.forbiddenWords ?? "",
  });
  const [automationEnabled, setAutomationEnabled] = useState(settings.autoGenerateOnSync);
  const [syncSettingsDraft, setSyncSettingsDraft] = useState<SyncSettingsDraft>({
    autoSyncProducts: settings.autoSyncProducts,
    autoSyncOtherImages: settings.autoSyncOtherImages,
  });
  const [activeTab, setActiveTab] = useState<"brand" | "automation" | "ai" | "sync">("brand");
  const [aiProvider, setAiProvider] = useState<"gemini" | "openai" | "anthropic">(
    settings.aiProvider === "openai" || settings.aiProvider === "anthropic" ? settings.aiProvider : "gemini",
  );
  const pendingIntent = navigation.formData?.get("intent");
  const isResettingBrand = resetBrandFetcher.state !== "idle";
  const isSavingBrand = navigation.state !== "idle" && pendingIntent === "save-brand";
  const isRemovingAutomation = resetAutomationFetcher.state !== "idle";
  const isSavingAutomation = navigation.state !== "idle" && pendingIntent === "save-automation";
  const isResettingSync = resetSyncFetcher.state !== "idle";
  const isSavingSyncSettings = navigation.state !== "idle" && pendingIntent === "save-sync";
  const isResettingAi = resetAiFetcher.state !== "idle";
  const isSavingAi = navigation.state !== "idle" && pendingIntent === "save-ai";
  const showAiReset = hasCustomApiKeys[aiProvider];
  const aiConnectionSaved = hasCustomApiKeys[aiProvider];

  // Save is enabled only when the form actually differs from what's stored.
  const brandVoiceDirty = brandVoiceDraft.defaultLanguage !== settings.defaultLanguage
    || brandVoiceDraft.tone !== settings.tone
    || brandVoiceDraft.contentCategory !== settings.contentCategory
    || brandVoiceDraft.brandDescription !== (settings.brandDescription ?? "")
    || brandVoiceDraft.includeBrandName !== settings.includeBrandName
    || brandVoiceDraft.targetKeywords !== (settings.targetKeywords ?? "")
    || brandVoiceDraft.forbiddenWords !== (settings.forbiddenWords ?? "");
  const syncSettingsDirty = syncSettingsDraft.autoSyncProducts !== settings.autoSyncProducts
    || syncSettingsDraft.autoSyncOtherImages !== settings.autoSyncOtherImages;
  const automationDirty = automationEnabled !== settings.autoGenerateOnSync;

  // Reset appears only when there is something stored to clear.
  const showBrandReset = settings.defaultLanguage !== "en"
    || settings.tone !== "professional"
    || settings.contentCategory !== "general"
    || Boolean(settings.brandDescription || settings.includeBrandName || settings.targetKeywords || settings.forbiddenWords);
  const showSyncReset = settings.autoSyncProducts || settings.autoSyncOtherImages;
  const showAutomationReset = settings.autoGenerateOnSync;

  useEffect(() => {
    if (actionData && "savedBrand" in actionData && actionData.savedBrand === true) {
      setBrandJustSaved(true);
      setBrandVoiceDraft({
        defaultLanguage: settings.defaultLanguage,
        tone: settings.tone,
        contentCategory: settings.contentCategory,
        brandDescription: settings.brandDescription ?? "",
        includeBrandName: settings.includeBrandName,
        targetKeywords: settings.targetKeywords ?? "",
        forbiddenWords: settings.forbiddenWords ?? "",
      });
    }
    if (actionData && "savedAutomation" in actionData && actionData.savedAutomation === true) setAutomationJustSaved(true);
    if (actionData && "savedSyncSettings" in actionData && actionData.savedSyncSettings === true) {
      setSyncJustSaved(true);
      setSyncSettingsDraft({
        autoSyncProducts: settings.autoSyncProducts,
        autoSyncOtherImages: settings.autoSyncOtherImages,
      });
    }
  }, [
    actionData,
    settings.defaultLanguage,
    settings.tone,
    settings.contentCategory,
    settings.brandDescription,
    settings.includeBrandName,
    settings.targetKeywords,
    settings.forbiddenWords,
    settings.autoSyncProducts,
    settings.autoSyncOtherImages,
  ]);

  useEffect(() => {
    if (resetBrandFetcher.data && "resetBrand" in resetBrandFetcher.data && resetBrandFetcher.data.resetBrand === true) {
      setBrandJustSaved(false);
      setBrandVoiceDraft({
        defaultLanguage: settings.defaultLanguage,
        tone: settings.tone,
        contentCategory: settings.contentCategory,
        brandDescription: settings.brandDescription ?? "",
        includeBrandName: settings.includeBrandName,
        targetKeywords: settings.targetKeywords ?? "",
        forbiddenWords: settings.forbiddenWords ?? "",
      });
    }
  }, [
    resetBrandFetcher.data,
    settings.defaultLanguage,
    settings.tone,
    settings.contentCategory,
    settings.brandDescription,
    settings.includeBrandName,
    settings.targetKeywords,
    settings.forbiddenWords,
  ]);

  useEffect(() => {
    if (resetSyncFetcher.data && "resetSyncSettings" in resetSyncFetcher.data && resetSyncFetcher.data.resetSyncSettings === true) {
      setSyncJustSaved(false);
      setSyncSettingsDraft({
        autoSyncProducts: settings.autoSyncProducts,
        autoSyncOtherImages: settings.autoSyncOtherImages,
      });
    }
  }, [resetSyncFetcher.data, settings.autoSyncProducts, settings.autoSyncOtherImages]);

  const updateBrandVoice = <K extends keyof BrandVoiceDraft>(key: K, value: BrandVoiceDraft[K]) => {
    setBrandJustSaved(false);
    setBrandVoiceDraft((current) => ({ ...current, [key]: value }));
  };

  return (
    <s-page heading="Settings" inlineSize="large">
      <s-paragraph>Configure how AI writes alt text for your store.</s-paragraph>

      <div className="app-settings-layout">
        <div className="app-settings-nav">
          <div className="app-settings-nav__card">
            <button
              type="button"
              className={`app-settings-nav__item${activeTab === "brand" ? " app-settings-nav__item--active" : ""}`}
              onClick={() => setActiveTab("brand")}
            >
              <s-icon type="wand" />
              Brand voice
            </button>
            <button
              type="button"
              className={`app-settings-nav__item${activeTab === "automation" ? " app-settings-nav__item--active" : ""}`}
              onClick={() => setActiveTab("automation")}
            >
              <s-icon type="bolt" />
              Automation
            </button>
            {/* AI connection — hidden while the app runs the manual (template) flow.
            <button
              type="button"
              className={`app-settings-nav__item${activeTab === "ai" ? " app-settings-nav__item--active" : ""}`}
              onClick={() => setActiveTab("ai")}
            >
              <s-icon type="key" />
              AI connection
            </button>
            */}
            <button
              type="button"
              className={`app-settings-nav__item${activeTab === "sync" ? " app-settings-nav__item--active" : ""}`}
              onClick={() => setActiveTab("sync")}
            >
              <s-icon type="refresh" />
              Sync settings
            </button>
          </div>
        </div>

        <div className="app-settings-content">
          {activeTab === "brand" ? (
            <Form method="post">
              <Card>
                <input type="hidden" name="intent" value="save-brand" />
                <input type="hidden" name="tone" value={brandVoiceDraft.tone} />
                <input type="hidden" name="contentCategory" value={brandVoiceDraft.contentCategory} />
                <input type="hidden" name="brandDescription" value={brandVoiceDraft.brandDescription} />
                <input type="hidden" name="includeBrandName" value={String(brandVoiceDraft.includeBrandName)} />
                <input type="hidden" name="targetKeywords" value={brandVoiceDraft.targetKeywords} />
                <input type="hidden" name="forbiddenWords" value={brandVoiceDraft.forbiddenWords} />
                <div className="app-settings-card-header">
                  <s-icon type="wand" />
                  <div>
                    <div className="app-settings-card-header__title">
                      Brand voice
                      {!canEditBrandVoice ? <span className="app-plan-badge">Growth+</span> : null}
                      {!canEditBrandVoice ? <a className="app-upgrade-link" href="/app/pricing">Upgrade to enable →</a> : null}
                    </div>
                    <s-text color="subdued">Applied to every AI generation.</s-text>
                  </div>
                </div>

                <div className="app-settings-grid">
                  {/* Default language — hidden while generation is template-only.
                      Templates copy product fields as-is, so the language never
                      changes the output. Restore with the AI flow.
                  <SearchableSelect
                    label="Default language"
                    name="defaultLanguage"
                    value={brandVoiceDraft.defaultLanguage}
                    options={LANGUAGE_OPTIONS}
                    onChange={(value) => {
                      updateBrandVoice("defaultLanguage", value);
                    }}
                  />
                  */}
                  <s-select
                    label="Tone of voice"
                    value={brandVoiceDraft.tone}
                    disabled={!canEditBrandVoice}
                    onChange={(event) => updateBrandVoice("tone", event.currentTarget.value)}
                  >
                    {TONE_OPTIONS.map((option) => (
                      <s-option key={option.value} value={option.value}>
                        {option.label}
                      </s-option>
                    ))}
                  </s-select>
                  <s-select
                    label="Content category"
                    value={brandVoiceDraft.contentCategory}
                    disabled={!canEditBrandVoice}
                    onChange={(event) => updateBrandVoice("contentCategory", event.currentTarget.value)}
                  >
                    <s-option value="general">General products</s-option>
                    <s-option value="adult">Adult products (18+)</s-option>
                  </s-select>
                </div>

                <s-paragraph>Choose &apos;Adult products (18+)&apos; if your store sells explicit merchandise. The AI will identify subjects accurately.</s-paragraph>

                <s-text-area
                  label="Brand description"
                  value={brandVoiceDraft.brandDescription}
                  placeholder="2-3 sentences about your brand. The AI uses this to make alt text feel on-brand."
                  disabled={!canEditBrandVoice}
                  onInput={(event) => updateBrandVoice("brandDescription", event.currentTarget.value)}
                />

                <s-checkbox
                  label="Include brand name in alt text"
                  value="true"
                  checked={brandVoiceDraft.includeBrandName}
                  disabled={!canEditBrandVoice}
                  onChange={(event) => {
                    const target = event.target as HTMLElement & { checked?: boolean };
                    updateBrandVoice("includeBrandName", Boolean(target.checked));
                  }}
                />
                <s-text color="subdued">Boosts SEO for branded search terms</s-text>

                <div className="app-settings-grid">
                  <div>
                    <s-text-field
                      label="Target keywords"
                      value={brandVoiceDraft.targetKeywords}
                      placeholder="Type and press Enter"
                      disabled={!canEditBrandVoice}
                      onInput={(event) => updateBrandVoice("targetKeywords", event.currentTarget.value)}
                    />
                    <s-text color="subdued">Weave these in naturally for SEO</s-text>
                  </div>
                  <div>
                    <s-text-field
                      label="Forbidden words"
                      value={brandVoiceDraft.forbiddenWords}
                      placeholder="Type and press Enter"
                      disabled={!canEditBrandVoice}
                      onInput={(event) => updateBrandVoice("forbiddenWords", event.currentTarget.value)}
                    />
                    <s-text color="subdued">The AI will avoid these</s-text>
                  </div>
                </div>

                {!canEditBrandVoice ? (
                  <a className="app-upgrade-link" href="/app/pricing">Upgrade to enable →</a>
                ) : (
                  <div className="app-settings-actions">
                    {showBrandReset ? (
                      <AppButton
                        type="button"
                        variant="primary"
                        tone="critical"
                        className="app-reset-action-button"
                        disabled={isResettingBrand || isSavingBrand}
                        onClick={() => {
                          const formData = new FormData();
                          formData.set("resetBrand", "true");
                          resetBrandFetcher.submit(formData, { method: "post" });
                        }}
                      >
                        {isResettingBrand ? "Resetting…" : "Reset"}
                      </AppButton>
                    ) : null}
                    <AppButton
                      type="submit"
                      variant={brandJustSaved && !brandVoiceDirty ? "secondary" : "primary"}
                      className={brandJustSaved && !brandVoiceDirty ? "app-saved-action-button" : ""}
                      disabled={!brandVoiceDirty || isSavingBrand || isResettingBrand}
                    >
                      {isSavingBrand ? "Saving…" : brandJustSaved && !brandVoiceDirty ? "Saved" : "Save settings"}
                    </AppButton>
                  </div>
                )}
              </Card>
            </Form>
          ) : activeTab === "automation" ? (
            <Form method="post">
              <Card>
                <input type="hidden" name="intent" value="save-automation" />
                <input type="hidden" name="removeAutomation" value="false" />
                <div className="app-settings-card-header">
                  <s-icon type="bolt" />
                  <div>
                    <div className="app-settings-card-header__title">Automation</div>
                    <s-text color="subdued">Auto-generate alt text as your catalog changes.</s-text>
                  </div>
                </div>
                <s-checkbox
                  label="Auto-generate alt text for new images"
                  name="autoGenerateOnSync"
                  value="true"
                  checked={automationEnabled}
                  disabled={!canEditBrandVoice}
                  onChange={(event) => {
                    const target = event.target as HTMLElement & { checked?: boolean };
                    setAutomationJustSaved(false);
                    setAutomationEnabled(Boolean(target.checked));
                  }}
                />
                <s-paragraph>When new product or Shopify Files images are added and synced, we&apos;ll write alt text for them automatically.</s-paragraph>
                {!canEditBrandVoice ? (
                  <a className="app-upgrade-link" href="/app/pricing">Upgrade to enable →</a>
                ) : (
                  <div className="app-settings-actions">
                    {showAutomationReset ? (
                      <AppButton
                        type="button"
                        variant="primary"
                        tone="critical"
                        className="app-reset-action-button"
                        disabled={isRemovingAutomation || isSavingAutomation}
                        onClick={() => {
                          const formData = new FormData();
                          formData.set("intent", "save-automation");
                          formData.set("removeAutomation", "true");
                          resetAutomationFetcher.submit(formData, { method: "post" });
                        }}
                      >
                        {isRemovingAutomation ? "Removing…" : "Remove automation"}
                      </AppButton>
                    ) : null}
                    <AppButton
                      type="submit"
                      variant={automationJustSaved && !automationDirty ? "secondary" : "primary"}
                      className={automationJustSaved && !automationDirty ? "app-saved-action-button" : ""}
                      disabled={!automationDirty || isSavingAutomation || isRemovingAutomation}
                      onClick={(event) => setFormFlag(event, "removeAutomation", false)}
                    >
                      {isSavingAutomation ? "Saving…" : automationJustSaved && !automationDirty ? "Saved" : "Save automation"}
                    </AppButton>
                  </div>
                )}
              </Card>
            </Form>
          ) : activeTab === "sync" ? (
            <Form method="post">
              <Card>
                <input type="hidden" name="intent" value="save-sync" />
                <input type="hidden" name="autoSyncProducts" value={String(syncSettingsDraft.autoSyncProducts)} />
                <input type="hidden" name="autoSyncOtherImages" value={String(syncSettingsDraft.autoSyncOtherImages)} />
                <div className="app-settings-card-header">
                  <s-icon type="refresh" />
                  <div>
                    <div className="app-settings-card-header__title">Sync settings</div>
                    <s-text color="subdued">Choose which new Shopify images are discovered automatically.</s-text>
                  </div>
                </div>

                <s-stack direction="block" gap="base">
                  <div>
                    <s-checkbox
                      label="Auto-sync new product images"
                      value="true"
                      checked={syncSettingsDraft.autoSyncProducts}
                      onChange={(event) => {
                        const target = event.target as HTMLElement & { checked?: boolean };
                        setSyncJustSaved(false);
                        setSyncSettingsDraft((current) => ({ ...current, autoSyncProducts: Boolean(target.checked) }));
                      }}
                    />
                    <s-text color="subdued">New product images are synced when Shopify sends the product-created event.</s-text>
                  </div>
                  <div>
                    <s-checkbox
                      label="Auto-sync new Other Images"
                      value="true"
                      checked={syncSettingsDraft.autoSyncOtherImages}
                      onChange={(event) => {
                        const target = event.target as HTMLElement & { checked?: boolean };
                        setSyncJustSaved(false);
                        setSyncSettingsDraft((current) => ({ ...current, autoSyncOtherImages: Boolean(target.checked) }));
                      }}
                    />
                    <s-text color="subdued">Shopify Files are checked automatically while the app is open. You can still use Sync Images at any time.</s-text>
                  </div>
                </s-stack>

                <div className="app-settings-actions">
                  {showSyncReset ? (
                    <AppButton
                      type="button"
                      variant="primary"
                      tone="critical"
                      className="app-reset-action-button"
                      disabled={isResettingSync || isSavingSyncSettings}
                      onClick={() => {
                        const formData = new FormData();
                        formData.set("resetSync", "true");
                        resetSyncFetcher.submit(formData, { method: "post" });
                      }}
                    >
                      {isResettingSync ? "Resetting…" : "Reset"}
                    </AppButton>
                  ) : null}
                  <AppButton
                    type="submit"
                    variant={syncJustSaved && !syncSettingsDirty ? "secondary" : "primary"}
                    className={syncJustSaved && !syncSettingsDirty ? "app-saved-action-button" : ""}
                    disabled={!syncSettingsDirty || isSavingSyncSettings || isResettingSync}
                  >
                    {isSavingSyncSettings ? "Saving…" : syncJustSaved && !syncSettingsDirty ? "Saved" : "Save sync settings"}
                  </AppButton>
                </div>
              </Card>
            </Form>
          ) : null}
          {/* AI connection panel — disabled while the app runs the manual (template)
              flow. Restore this branch (and its nav item above) to re-enable it.
          {activeTab === "ai" ? (
            <Form method="post">
              <Card>
                <div className="app-settings-card-header">
                  <s-icon type="key" />
                  <div>
                    <div className="app-settings-card-header__title">AI connection</div>
                    <s-text color="subdued">Choose a provider and securely connect your own API key.</s-text>
                  </div>
                </div>
                <input type="hidden" name="intent" value="save-ai" />
                <input type="hidden" name="resetAi" value="false" />
                <s-select
                  label="Active AI provider"
                  name="aiProvider"
                  value={aiProvider}
                  onChange={(event) => setAiProvider(event.currentTarget.value as "gemini" | "openai" | "anthropic")}
                >
                  <s-option value="gemini">Google Gemini</s-option>
                  <s-option value="openai">OpenAI</s-option>
                  <s-option value="anthropic">Anthropic Claude</s-option>
                </s-select>

                {aiProvider === "gemini" ? <div className="app-ai-provider-card">
                  <div className="app-ai-provider-heading">
                    <div className="app-settings-card-header__title">Google Gemini</div>
                    {hasCustomApiKeys.gemini ? <span className="app-ai-key-badge">Connected</span> : null}
                  </div>
                  <div className="app-ai-provider-grid">
                    <ApiKeyField key={`gemini-${hasCustomApiKeys.gemini}`} id="gemini-api-key" name="geminiApiKey" label="Gemini API key" hasSavedKey={hasCustomApiKeys.gemini} savedKeyLength={savedApiKeyLengths.gemini} placeholder="Enter Gemini API key" />
                    <s-select label="Model" name="geminiModel" value={GEMINI_MODELS.some(([id]) => id === settings.aiModel) ? settings.aiModel : GEMINI_MODELS[0][0]}>
                      {GEMINI_MODELS.map(([id, label]) => <s-option key={id} value={id}>{label}</s-option>)}
                    </s-select>
                  </div>
                </div> : null}

                {aiProvider === "openai" ? <div className="app-ai-provider-card">
                  <div className="app-ai-provider-heading">
                    <div className="app-settings-card-header__title">OpenAI</div>
                    {hasCustomApiKeys.openai ? <span className="app-ai-key-badge">Connected</span> : null}
                  </div>
                  <div className="app-ai-provider-grid">
                    <ApiKeyField key={`openai-${hasCustomApiKeys.openai}`} id="openai-api-key" name="openaiApiKey" label="OpenAI API key" hasSavedKey={hasCustomApiKeys.openai} savedKeyLength={savedApiKeyLengths.openai} placeholder="Enter OpenAI API key" />
                    <s-select label="Model" name="openaiModel" value={OPENAI_MODELS.some(([id]) => id === settings.openaiModel) ? settings.openaiModel : OPENAI_MODELS[0][0]}>
                      {OPENAI_MODELS.map(([id, label]) => <s-option key={id} value={id}>{label}</s-option>)}
                    </s-select>
                  </div>
                </div> : null}

                {aiProvider === "anthropic" ? <div className="app-ai-provider-card">
                  <div className="app-ai-provider-heading">
                    <div className="app-settings-card-header__title">Anthropic Claude</div>
                    {hasCustomApiKeys.anthropic ? <span className="app-ai-key-badge">Connected</span> : null}
                  </div>
                  <div className="app-ai-provider-grid">
                    <ApiKeyField key={`anthropic-${hasCustomApiKeys.anthropic}`} id="anthropic-api-key" name="anthropicApiKey" label="Claude API key" hasSavedKey={hasCustomApiKeys.anthropic} savedKeyLength={savedApiKeyLengths.anthropic} placeholder="Enter Anthropic API key" />
                    <s-select label="Model" name="anthropicModel" value={ANTHROPIC_MODELS.some(([id]) => id === settings.anthropicModel) ? settings.anthropicModel : ANTHROPIC_MODELS[0][0]}>
                      {ANTHROPIC_MODELS.map(([id, label]) => <s-option key={id} value={id}>{label}</s-option>)}
                    </s-select>
                  </div>
                </div> : null}
                <s-paragraph>Saved keys are encrypted, never displayed again, and only the active provider is used for generation.</s-paragraph>
                <div className="app-ai-connection-actions">
                  {showAiReset ? (
                    <AppButton
                      type="button"
                      variant="primary"
                      tone="critical"
                      className="app-reset-action-button"
                      disabled={isResettingAi || isSavingAi}
                      onClick={() => {
                        const formData = new FormData();
                        formData.set("intent", "save-ai");
                        formData.set("resetAi", "true");
                        formData.set("aiProvider", aiProvider);
                        resetAiFetcher.submit(formData, { method: "post" });
                      }}
                    >
                      {isResettingAi ? "Resetting…" : "Reset connection"}
                    </AppButton>
                  ) : null}
                  <AppButton
                    type="submit"
                    variant={aiConnectionSaved ? "secondary" : "primary"}
                    className={aiConnectionSaved ? "app-saved-action-button" : ""}
                    disabled={aiConnectionSaved || isSavingAi || isResettingAi}
                    onClick={(event) => setFormFlag(event, "resetAi", false)}
                  >
                    {isSavingAi ? "Saving…" : aiConnectionSaved ? "Saved" : "Save AI connection"}
                  </AppButton>
                </div>
              </Card>
            </Form>
          ) : null}
          */}
        </div>
      </div>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
