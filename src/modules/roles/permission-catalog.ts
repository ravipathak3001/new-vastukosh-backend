/**
 * Every permission a custom role can grant. Deliberately a fixed, curated set
 * (not free-text) so the admin UI can render a checkbox matrix and a role can
 * never reference a permission that doesn't gate anything.
 *
 * Adding a new gated action: add the key here, then use
 * `authScopes: { permission: "the.key" }` on the resolver.
 */
export const PERMISSION_CATALOG = [
  { key: "dashboard.view", category: "Dashboard", label: "View the dashboard" },

  { key: "orders.view", category: "Orders", label: "View orders" },
  {
    key: "orders.manage",
    category: "Orders",
    label: "Verify, ship, cancel, and refund orders",
  },
  {
    key: "orders.automation",
    category: "Orders",
    label: "Change Shiprocket automation settings",
  },

  { key: "catalog.view", category: "Catalog", label: "View products and collections" },
  {
    key: "catalog.manage",
    category: "Catalog",
    label: "Create, edit, archive products and collections",
  },

  { key: "promos.view", category: "Promo codes", label: "View promo codes" },
  { key: "promos.manage", category: "Promo codes", label: "Create, edit, delete promo codes" },

  { key: "bookings.view", category: "Bookings", label: "View consultation & pooja bookings" },
  {
    key: "bookings.manage",
    category: "Bookings",
    label: "Confirm, reschedule, refund bookings; manage consultation & pooja catalog",
  },

  { key: "experts.view", category: "Experts", label: "View experts, their profiles, wallets and reviews" },
  {
    key: "experts.manage",
    category: "Experts",
    label: "Approve / suspend experts, set commission and marketplace settings",
  },
  { key: "payouts.manage", category: "Experts", label: "Pay, reject and adjust expert cashouts" },

  { key: "content.view", category: "Content", label: "View CMS content" },
  {
    key: "content.manage",
    category: "Content",
    label: "Edit testimonials, FAQs, legal docs, and pages",
  },

  { key: "daily.view", category: "Daily", label: "View daily mantras, verses, and share cards" },
  {
    key: "daily.manage",
    category: "Daily",
    label: "Edit daily mantras, Sanskrit verses, and shareable cards",
  },

  { key: "muhurta.view", category: "Muhurat", label: "View muhurat occasions, prices and paid searches" },
  { key: "muhurta.manage", category: "Muhurat", label: "Turn muhurat occasions on or off, set free or paid and prices" },

  { key: "media.view", category: "Media", label: "Browse the image library" },
  {
    key: "media.manage",
    category: "Media",
    label: "Upload, rename and delete images",
  },

  { key: "marketing.view", category: "Marketing", label: "View contact inbox and subscribers" },
  {
    key: "marketing.manage",
    category: "Marketing",
    label: "Update contact and subscriber status",
  },

  { key: "settings.manage", category: "Settings", label: "Edit site settings, redirects, announcement bar" },

  { key: "returns.view", category: "Returns", label: "View return requests" },
  {
    key: "returns.manage",
    category: "Returns",
    label: "Approve, reject, schedule pickup, refund returns",
  },

  { key: "users.view", category: "Users", label: "View customer and admin accounts" },
  { key: "users.manage", category: "Users", label: "Grant or revoke admin-panel access" },

  { key: "roles.manage", category: "Roles", label: "Create roles, add admin users, reset their passwords and pause their access" },

  { key: "security.view", category: "Security", label: "View the admin sign-in log (devices, locations, failed attempts)" },

  { key: "reports.view", category: "Reports", label: "View sales, product, shipping, earnings and visitor reports and heatmaps" },
] as const;

export type PermissionKey = (typeof PERMISSION_CATALOG)[number]["key"];

export const ALL_PERMISSION_KEYS: PermissionKey[] = PERMISSION_CATALOG.map((p) => p.key);

export function isPermissionKey(value: string): value is PermissionKey {
  return (ALL_PERMISSION_KEYS as string[]).includes(value);
}
