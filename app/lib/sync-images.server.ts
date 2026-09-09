import prisma from "../db.server";
import { authenticate } from "../shopify.server";

type AdminClient = Awaited<ReturnType<typeof authenticate.admin>>["admin"];

const PAGE_SIZE = 25;
const MAX_PAGES = 50;
const GRAPHQL_MAX_ATTEMPTS = 3;

async function graphqlWithRetry(
  admin: AdminClient,
  query: string,
  variables: Record<string, unknown>,
): Promise<Response> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= GRAPHQL_MAX_ATTEMPTS; attempt += 1) {
    try {
      return await admin.graphql(query, { variables });
    } catch (error) {
      lastError = error;
      console.error(`[image-sync] Shopify GraphQL request failed (attempt ${attempt}/${GRAPHQL_MAX_ATTEMPTS}):`, error);
      if (attempt < GRAPHQL_MAX_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** (attempt - 1)));
      }
    }
  }

  throw new Error("Shopify Admin API is temporarily unavailable. Please try syncing again.", { cause: lastError });
}

const PRODUCT_IMAGES_QUERY = `#graphql
  query SyncProductImages($first: Int!, $after: String, $query: String) {
    products(first: $first, after: $after, query: $query) {
      pageInfo { hasNextPage endCursor }
      edges {
        node {
          id
          title
          handle
          status
          vendor
          media(first: 100) {
            edges {
              node {
                ... on MediaImage {
                  id
                  alt
                  image { url }
                }
              }
            }
          }
          variants(first: 100) {
            nodes {
              selectedOptions { name value }
              media(first: 10) { nodes { id } }
            }
          }
        }
      }
    }
  }
`;

const OTHER_FILES_QUERY = `#graphql
  query SyncOtherImages($first: Int!, $after: String) {
    files(first: $first, after: $after, query: "media_type:Image used_in:none") {
      pageInfo { hasNextPage endCursor }
      edges {
        node {
          ... on MediaImage {
            id
            alt
            image { url }
          }
        }
      }
    }
  }
`;

type RawProductNode = {
  id: string;
  title: string;
  handle: string;
  status: string;
  vendor?: string | null;
  media: { edges: { node: { id?: string; alt?: string | null; image?: { url: string } | null } }[] };
  variants?: {
    nodes?: {
      selectedOptions?: { name: string; value: string }[];
      media?: { nodes?: { id?: string }[] };
    }[];
  };
};

/**
 * Labels each media with the option values shared by every variant using it.
 * A photo on Red/S, Red/M and Red/L becomes "Red"; a photo used by variants of
 * different colours gets no label, since nothing distinguishes it.
 */
function variantLabelsByMediaId(product: RawProductNode): Map<string, string> {
  const optionsPerMedia = new Map<string, { name: string; value: string }[][]>();

  for (const variant of product.variants?.nodes ?? []) {
    const options = variant.selectedOptions ?? [];
    if (options.length === 0) continue;
    for (const media of variant.media?.nodes ?? []) {
      if (!media.id) continue;
      const list = optionsPerMedia.get(media.id) ?? [];
      list.push(options);
      optionsPerMedia.set(media.id, list);
    }
  }

  const labels = new Map<string, string>();
  for (const [mediaId, variantOptions] of optionsPerMedia) {
    const [first, ...rest] = variantOptions;
    const shared = first.filter((option) =>
      rest.every((other) => other.some((o) => o.name === option.name && o.value === option.value)),
    );
    if (shared.length > 0) labels.set(mediaId, shared.map((option) => option.value).join(" "));
  }
  return labels;
}

export async function syncProductImages(
  admin: AdminClient,
  shop: string,
  productStatus: "active" | "draft" | "all" = "all",
): Promise<number> {
  let after: string | null = null;
  let hasNextPage = true;
  let pageCount = 0;
  let syncedCount = 0;
  const query = productStatus === "all" ? null : `status:${productStatus}`;

  // ProductImage IDs belong to Shopify's removed legacy image API. Current
  // mutations require MediaImage IDs, so discard legacy rows before resyncing.
  await prisma.productImage.deleteMany({
    where: { shop, shopifyImageId: { startsWith: "gid://shopify/ProductImage/" } },
  });

  while (hasNextPage && pageCount < MAX_PAGES) {
    const response = await graphqlWithRetry(admin, PRODUCT_IMAGES_QUERY, { first: PAGE_SIZE, after, query });
    const { data } = (await response.json()) as {
      data?: { products?: { edges?: { node: RawProductNode }[]; pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } } };
    };

    const edges = data?.products?.edges ?? [];
    for (const edge of edges) {
      const product = edge.node;
      const variantLabels = variantLabelsByMediaId(product);
      let position = 0;
      for (const imageEdge of product.media.edges) {
        const image = imageEdge.node;
        if (!image.id || !image.image?.url) continue;
        position += 1;
        const variantLabel = variantLabels.get(image.id) ?? null;
        await prisma.productImage.upsert({
          where: { shop_shopifyImageId: { shop, shopifyImageId: image.id } },
          create: {
            shop,
            shopifyImageId: image.id,
            shopifyProductId: product.id,
            productTitle: product.title,
            productHandle: product.handle,
            productStatus: product.status,
            productVendor: product.vendor ?? null,
            imageUrl: image.image.url,
            altText: image.alt ?? null,
            variantLabel,
            position,
            status: image.alt ? "completed" : "not_generated",
          },
          update: {
            productTitle: product.title,
            productHandle: product.handle,
            productStatus: product.status,
            productVendor: product.vendor ?? null,
            imageUrl: image.image.url,
            variantLabel,
            position,
            // Shopify can briefly return the old empty alt value immediately
            // after an update. Do not wipe a locally completed/in-progress
            // generation during that eventual-consistency window.
            ...(image.alt ? { altText: image.alt, status: "completed" } : {}),
          },
        });
        syncedCount += 1;
      }
    }

    hasNextPage = data?.products?.pageInfo?.hasNextPage ?? false;
    after = data?.products?.pageInfo?.endCursor ?? null;
    pageCount += 1;
  }

  return syncedCount;
}

type RawFileNode = { id: string; alt?: string | null; image?: { url: string } | null };

function fileNameFromUrl(imageUrl: string) {
  try {
    const name = new URL(imageUrl).pathname.split("/").pop();
    return name ? decodeURIComponent(name) : null;
  } catch {
    return null;
  }
}

export async function syncOtherImages(admin: AdminClient, shop: string): Promise<number> {
  let after: string | null = null;
  let hasNextPage = true;
  let pageCount = 0;
  let syncedCount = 0;
  const syncedFileIds: string[] = [];

  while (hasNextPage && pageCount < MAX_PAGES) {
    const response = await graphqlWithRetry(admin, OTHER_FILES_QUERY, { first: PAGE_SIZE, after });
    const { data } = (await response.json()) as {
      data?: { files?: { edges?: { node: RawFileNode }[]; pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } } };
    };

    const edges = data?.files?.edges ?? [];
    for (const edge of edges) {
      const file = edge.node;
      if (!file.image?.url) continue;
      const fileName = fileNameFromUrl(file.image.url);
      syncedFileIds.push(file.id);
      await prisma.otherImage.upsert({
        where: { shop_shopifyFileId: { shop, shopifyFileId: file.id } },
        create: {
          shop,
          shopifyFileId: file.id,
          fileName,
          imageUrl: file.image.url,
          altText: file.alt ?? null,
          status: file.alt ? "completed" : "not_generated",
        },
        update: {
          fileName,
          imageUrl: file.image.url,
          ...(file.alt ? { altText: file.alt, status: "completed" } : {}),
        },
      });
      syncedCount += 1;
    }

    hasNextPage = data?.files?.pageInfo?.hasNextPage ?? false;
    after = data?.files?.pageInfo?.endCursor ?? null;
    pageCount += 1;
  }

  const productImageIds = (
    await prisma.productImage.findMany({
      where: { shop },
      select: { shopifyImageId: true },
    })
  ).map((image) => image.shopifyImageId);

  // Remove cached rows that are no longer returned as unattached files. This
  // also clears product images that older syncs placed in Other Images.
  await prisma.otherImage.deleteMany({
    where: {
      shop,
      ...(syncedFileIds.length > 0
        ? {
            OR: [
              { shopifyFileId: { notIn: syncedFileIds } },
              ...(productImageIds.length > 0 ? [{ shopifyFileId: { in: productImageIds } }] : []),
            ],
          }
        : {}),
    },
  });

  return syncedCount;
}
