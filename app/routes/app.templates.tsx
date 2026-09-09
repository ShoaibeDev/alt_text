import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useState } from "react";
import { useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { AppButton } from "../components/AppButton";
import { Card } from "../components/Card";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { useFetcherToast } from "../hooks/useFetcherToast";
import {
  deleteTemplate,
  listTemplates,
  saveTemplate,
  setDefaultTemplate,
} from "../lib/alt-text-templates.server";
import { TEMPLATE_BODY_MAX, TEMPLATE_NAME_MAX, TEMPLATE_TOKENS } from "../lib/template-fields";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  return { templates: await listTemplates(session.shop) };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = String(formData.get("intent") ?? "");

  if (intent === "delete") {
    const result = await deleteTemplate(session.shop, String(formData.get("id") ?? ""));
    return result.ok ? { deleted: true } : { error: result.error };
  }

  if (intent === "select") {
    const result = await setDefaultTemplate(session.shop, String(formData.get("id") ?? ""));
    return result.ok ? { selected: true } : { error: result.error };
  }

  if (intent === "save") {
    const id = String(formData.get("id") ?? "").trim();
    const result = await saveTemplate(session.shop, {
      id: id || undefined,
      name: String(formData.get("name") ?? ""),
      body: String(formData.get("body") ?? ""),
    });
    return result.ok ? { saved: true } : { error: result.error };
  }

  return null;
};

type Draft = { id: string; name: string; body: string };

const EMPTY_DRAFT: Draft = { id: "", name: "", body: "" };
const MODAL_ID = "template-modal";

export default function Templates() {
  const { templates } = useLoaderData<typeof loader>();
  const saveFetcher = useFetcher<{ saved?: boolean; error?: string }>();
  const deleteFetcher = useFetcher<{ deleted?: boolean; error?: string }>();
  const selectFetcher = useFetcher<{ selected?: boolean; error?: string }>();
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);

  const isSaving = saveFetcher.state !== "idle";
  const isEditing = draft.id !== "";

  useFetcherToast(saveFetcher, (data) => data.error ?? "Template saved.");
  useFetcherToast(deleteFetcher, (data) => data.error ?? "Template deleted.");
  useFetcherToast(selectFetcher, (data) => data.error ?? "Template selected for generating.");

  const submitDraft = () => {
    const formData = new FormData();
    formData.set("intent", "save");
    formData.set("id", draft.id);
    formData.set("name", draft.name);
    formData.set("body", draft.body);
    saveFetcher.submit(formData, { method: "post" });
    setDraft(EMPTY_DRAFT);
  };

  const submitId = (intent: "delete" | "select", id: string) => {
    const formData = new FormData();
    formData.set("intent", intent);
    formData.set("id", id);
    const fetcher = intent === "delete" ? deleteFetcher : selectFetcher;
    fetcher.submit(formData, { method: "post" });
  };

  const appendToken = (token: string) => {
    setDraft((current) => ({ ...current, body: `${current.body}${current.body ? " " : ""}${token}` }));
  };

  return (
    <s-page inlineSize="large">
      <PageHeader
        title="Templates"
        subtitle="Saved alt-text patterns you can apply when generating images."
        actions={
          <>
            <AppButton href="/app/product-images" variant="secondary">Back to images</AppButton>
            <s-button
              command="--show"
              commandFor={MODAL_ID}
              variant="primary"
              onClick={() => setDraft(EMPTY_DRAFT)}
            >
              Create template
            </s-button>
          </>
        }
      />

      <Card heading={`Your templates (${templates.length})`}>
        {templates.length === 0 ? (
          <EmptyState
            heading="No templates yet"
            description="Create one to reuse the same alt-text pattern across your catalog."
          />
        ) : (
          <>
            <s-text color="subdued">Tick a template to use it by default when generating alt text.</s-text>
            <div className="app-template-list">
              {templates.map((template) => (
                <div
                  key={template.id}
                  className={`app-template-list__item${template.isDefault ? " app-template-list__item--selected" : ""}`}
                >
                  <input
                    type="checkbox"
                    className="app-template-list__check"
                    checked={template.isDefault}
                    disabled={template.isDefault || selectFetcher.state !== "idle"}
                    onChange={() => submitId("select", template.id)}
                    aria-label={`Use ${template.name} when generating`}
                  />
                  <div className="app-template-list__body">
                    <strong>
                      {template.name}
                      {template.isDefault ? <span className="app-template-list__badge">Selected</span> : null}
                    </strong>
                    <code>{template.body}</code>
                  </div>
                  <div className="app-template-list__actions">
                    <s-button
                      command="--show"
                      commandFor={MODAL_ID}
                      variant="secondary"
                      onClick={() => setDraft({ id: template.id, name: template.name, body: template.body })}
                    >
                      Edit
                    </s-button>
                    <AppButton
                      type="button"
                      variant="secondary"
                      tone="critical"
                      onClick={() => submitId("delete", template.id)}
                    >
                      Delete
                    </AppButton>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </Card>

      <s-modal id={MODAL_ID} heading={isEditing ? "Edit template" : "Create template"}>
        <s-paragraph>Mix product fields with your own wording. The same pattern applies to every selected image.</s-paragraph>

        <s-text-field
          label="Template name"
          value={draft.name}
          maxLength={TEMPLATE_NAME_MAX}
          placeholder="e.g. Brand first"
          onInput={(event) => {
            const name = event.currentTarget.value;
            setDraft((current) => ({ ...current, name }));
          }}
        />

        <div className="app-template-builder__tokens" style={{ marginTop: "0.75rem" }}>
          {TEMPLATE_TOKENS.map((token) => (
            <button key={token.token} type="button" title={token.detail} onClick={() => appendToken(token.token)}>
              + {token.label}
            </button>
          ))}
        </div>

        <label className="app-template-builder__label" htmlFor="template-body">Template</label>
        <textarea
          id="template-body"
          className="app-template-textarea"
          value={draft.body}
          maxLength={TEMPLATE_BODY_MAX}
          placeholder="e.g. {{title}} — {{vendor}}"
          onChange={(event) => {
            const body = event.currentTarget.value;
            setDraft((current) => ({ ...current, body }));
          }}
        />

        <div className="app-actions" style={{ display: "flex", justifyContent: "flex-end", gap: "0.6rem" }}>
          <s-button command="--hide" commandFor={MODAL_ID} variant="secondary" onClick={() => setDraft(EMPTY_DRAFT)}>
            Cancel
          </s-button>
          <s-button
            command="--hide"
            commandFor={MODAL_ID}
            variant="primary"
            disabled={isSaving || !draft.name.trim() || !draft.body.trim()}
            onClick={submitDraft}
          >
            {isEditing ? "Save changes" : "Add template"}
          </s-button>
        </div>
      </s-modal>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
