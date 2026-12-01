import { builder } from "../../graphql/builder.js";
import {
  earningsReport,
  engagementReport,
  heatmap,
  heatmapPages,
  productReport,
  rangeOf,
  salesReport,
  shippingReport,
  visitorReport,
} from "./reports.service.js";

/**
 * Admin reports. Each returns a JSON document (shape documented in
 * `reports.service.ts`) for a date range in Indian time, both ends inclusive.
 */
export function registerReportsModule() {
  builder.queryFields((t) => {
    const report = (description: string, run: (r: ReturnType<typeof rangeOf>) => Promise<unknown>) =>
      t.field({
        type: "JSON",
        authScopes: { permission: "reports.view" },
        description,
        args: {
          from: t.arg.string({ required: true, description: "yyyy-mm-dd (IST), inclusive" }),
          to: t.arg.string({ required: true, description: "yyyy-mm-dd (IST), inclusive" }),
        },
        resolve: (_p, { from, to }) => run(rangeOf(from, to)),
      });
    return {
      salesReport: report("Revenue, orders, AOV, refunds, payment methods, states, categories, promo codes, new vs returning customers.", salesReport),
      productReport: report("Per product: units, revenue, orders, views, clicks, add-to-carts, conversion, stock.", productReport),
      shippingReport: report("Fulfilment: shipped/delivered/awaiting/delayed, couriers, carrier statuses, days to ship and deliver, destinations, RTO, returns.", shippingReport),
      earningsReport: report("What the business earns: shop after refunds, platform share of bookings, muhurat sales, expert earnings and payouts.", earningsReport),
      visitorReport: report("Visitors, sessions, bounce, time on page, countries/states/cities, devices, browsers, OS, languages, referrers, campaigns, pages.", visitorReport),
      engagementReport: report("Most viewed, clicked and added-to-cart products; time on page and scroll depth per page.", engagementReport),
      heatmapPages: report("Pages that have click data, with click counts per device class.", heatmapPages),
      heatmap: t.field({
        type: "JSON",
        authScopes: { permission: "reports.view" },
        description: "Click heatmap for one page (path without the /en or /hi prefix) and device class.",
        args: {
          from: t.arg.string({ required: true }),
          to: t.arg.string({ required: true }),
          path: t.arg.string({ required: true }),
          device: t.arg.string({ required: true, description: "desktop · mobile · tablet" }),
        },
        resolve: (_p, a) => heatmap(rangeOf(a.from, a.to), a.path, a.device),
      }),
    };
  });
}
