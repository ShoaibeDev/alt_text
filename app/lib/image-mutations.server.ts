import { authenticate } from "../shopify.server";

type AdminClient = Awaited<ReturnType<typeof authenticate.admin>>["admin"];

type MutationResult = { succeeded: boolean; userErrors: { field?: string[] | null; message: string }[] };
const GRAPHQL_MAX_ATTEMPTS = 3;

async function updateFilesWithRetry(
  admin: AdminClient,
  mutation: string,
  files: { id: string; alt: string }[],
): Promise<MutationResult> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= GRAPHQL_MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await admin.graphql(mutation, { variables: { files } });
      const { data } = await response.json();
      const userErrors = data?.fileUpdate?.userErrors ?? [];
      return { succeeded: userErrors.length === 0, userErrors };
    } catch (error) {
      lastError = error;
      console.error(`[image-mutation] Shopify file update failed (attempt ${attempt}/${GRAPHQL_MAX_ATTEMPTS}):`, error);
      if (attempt < GRAPHQL_MAX_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** (attempt - 1)));
      }
    }
  }

  console.error("[image-mutation] Shopify file update failed after all retries:", lastError);
  return {
    succeeded: false,
    userErrors: [{ message: "Could not reach Shopify to save the alt text. Please try again." }],
  };
}

const UPDATE_PRODUCT_IMAGE_MUTATION = `#graphql
  mutation UpdateProductImageAlt($files: [FileUpdateInput!]!) {
    fileUpdate(files: $files) {
      files { id alt }
      userErrors { field message }
    }
  }
`;

const UPDATE_FILE_ALT_MUTATION = `#graphql
  mutation UpdateFileAlt($files: [FileUpdateInput!]!) {
    fileUpdate(files: $files) {
      userErrors { field message }
    }
  }
`;

export async function updateProductImageAltText(
  admin: AdminClient,
  _productId: string,
  imageId: string,
  altText: string,
): Promise<MutationResult> {
  return updateFilesWithRetry(admin, UPDATE_PRODUCT_IMAGE_MUTATION, [{ id: imageId, alt: altText }]);
}

export async function updateFileAltText(
  admin: AdminClient,
  fileId: string,
  altText: string,
): Promise<MutationResult> {
  return updateFilesWithRetry(admin, UPDATE_FILE_ALT_MUTATION, [{ id: fileId, alt: altText }]);
}
