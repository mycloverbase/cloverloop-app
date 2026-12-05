import { readFile } from "node:fs/promises";
import path from "node:path";
import { notFound } from "next/navigation";
import sharp from "sharp";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { DashboardOverview } from "@/components/dashboard/dashboard-overview";
import { PaymentSetupWarning } from "@/components/dashboard/payment-setup-warning";
import { ProfileEditor } from "@/components/dashboard/profile-editor";
import { RazorpayConnectionCard } from "@/components/dashboard/razorpay-connection-card";
import {
  AccountBasicsForm,
  AccountDeletionForm,
  NotificationPreferencesForm,
  PasswordChangeForm,
} from "@/components/dashboard/settings-forms";
import { ProductManager } from "@/components/storefront/product-manager";
import { StorefrontEditor } from "@/components/storefront/storefront-editor";
import { BundleOfferManager } from "@/components/storefront/bundle-offer-manager";
import DashboardHelpPage from "@/app/dashboard/help/page";
import { AutoDm } from "@/components/auto-dm/auto-dm";
import { CreatorReviews } from "@/components/reviews/creator-reviews";
import { CreatorOrders } from "@/components/orders/creator-orders";
import { ProBilling } from "@/components/billing/pro-billing";
import { GiftsReceived } from "@/components/cheers/gifts-received";
import { AnalyticsCards, CreateChoices, ProLockedNotice, UpcomingBookings } from "@/components/events/events-overview";
import { EventsSubnav } from "@/components/events/events-subnav";
import { EventForm } from "@/components/events/event-form";
import { ServiceForm } from "@/components/events/service-form";
import "@/components/events/events.css";
import "@/components/orders/orders.css";
import { parseGiftFilters, parseGiftsView } from "@/lib/cheers/dashboard";
import { parseProBillingState } from "@/lib/billing/subscription-view";
import { CreatorOrderDetail } from "@/components/orders/creator-order-detail";
import { parseOrderDetailRow, parseOrderFilters, parseOrderListRows, type ResendOutcome } from "@/lib/orders/creator-orders";
import type { CreatorProfile } from "@/lib/account/types";
import type { CreatorEntitlements } from "@/lib/account/entitlements";
import { PRODUCT_SUBCATEGORIES } from "@/lib/storefront/product-categories";
import { getRazorpayApplicationReadiness } from "@/lib/razorpay/oauth";
import {
  DEFAULT_STOREFRONT_CUSTOMIZATION,
  type CreatorStorefrontProduct,
  type StorefrontDisplay,
} from "@/lib/storefront/types";

export const metadata = {
  title: "Dashboard preview | CloverLoop",
  robots: { index: false, follow: false },
};

const now = "2026-11-20T10:00:00.000Z";

const profile: CreatorProfile = {
  user_id: "preview-user",
  display_name: "Aanya Mehra",
  username: "aanya",
  bio: "Illustrator and art educator from Pune making practical workbooks and templates.",
  location: "Pune",
  contact_number: null,
  social_links: [{ label: "Instagram", url: "https://instagram.com" }],
  avatar_path: "preview",
  product_announcements: true,
  marketing_emails: false,
  marketing_consent_at: null,
  created_at: now,
  updated_at: now,
};

const entitlements: CreatorEntitlements = {
  plan: "creator",
  monthlyPricePaise: 0,
  platformFeePercentage: 4,
  paidProductLimit: null,
  freeProductLimit: null,
  cumulativeGrossSalesLimitPaise: null,
  founderAllocationNumber: null,
  founderActivatedAt: null,
  founderExpiresAt: null,
  founderStatus: null,
  subscriptionStatus: null,
  nextBillingAt: null,
};

const sampleProducts: CreatorStorefrontProduct[] = [
  ["p1", "Sketch Daily: 30-Day Drawing Workbook", "Education & Learning", "Worksheets", 49900, "/images/resources/how-to-write-an-ebook.webp", true],
  ["p2", "Monsoon Light Lightroom Presets", "Design & Creativity", "Presets", 29900, "/images/resources/how-to-sell-presets.webp", true],
  ["p3", "Brand Kit Templates", "Design & Creativity", "Templates", 79900, "/images/resources/how-to-sell-canva-templates.webp", false],
  ["p4", "Weekly Creative Planner", "Productivity", "Planners", 0, "/images/resources/how-to-sell-printables.webp", true],
].map(([id, name, category, subcategory, pricePaise, coverImageUrl, isActive]) => ({
  id: id as string,
  name: name as string,
  description: "A practical digital product with clear instructions and an instant download.",
  category: category as string,
  subcategory: subcategory as string,
  productType: "digital" as const,
  isFree: pricePaise === 0,
  pricePaise: pricePaise as number,
  coverImageUrl: coverImageUrl as string,
  media: [],
  storefrontId: "preview-store",
  coverImagePath: "preview",
  isActive: isActive as boolean,
  isFeatured: id === "p2" || id === "p3",
  fileName: "product.pdf",
  fileSize: 4_200_000,
  fileMimeType: "application/pdf",
  firstListedAt: now,
  countedAsFree: pricePaise === 0,
  countedAsPaid: pricePaise !== 0,
  createdAt: now,
}));

async function sampleAvatar() {
  const source = await readFile(path.join(process.cwd(), "public/images/home/creator-community.webp"));
  const buffer = await sharp(source).extract({ left: 560, top: 190, width: 200, height: 200 }).resize(240, 240).webp().toBuffer();
  return `data:image/webp;base64,${buffer.toString("base64")}`;
}

export default async function DashboardPreviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  if (process.env.NODE_ENV !== "development") notFound();
  const query = await searchParams;
  const page = query.page ?? "overview";
  const empty = query.state === "empty";
  const avatarUrl = await sampleAvatar();
  const products = empty ? [] : sampleProducts;

  const storefront: StorefrontDisplay | null = empty ? null : {
    id: "preview-store",
    user_id: "preview-user",
    store_name: "Aanya Mehra",
    username: "aanya",
    description: "Illustrator and art educator from Pune. I make practical workbooks, presets and templates.",
    profile_image_path: "preview",
    banner_image_path: null,
    theme: (query.theme as StorefrontDisplay["theme"]) ?? "minimal",
    customization: {
      ...DEFAULT_STOREFRONT_CUSTOMIZATION,
      products: [],
      socialLinks: query.social === "1"
        ? [
            { id: "s1", platform: "Instagram", label: "Instagram", url: "https://www.instagram.com/abhijitraymusic" },
            { id: "s2", platform: "Facebook", label: "Facebook", url: "https://www.facebook.com/abhijitraymusic" },
            { id: "s3", platform: "YouTube", label: "YouTube", url: "https://www.youtube.com/@abhijitraymusic" },
            { id: "s4", platform: "Threads", label: "Threads", url: "https://www.threads.net/@abhijitraymusic" },
          ]
        : [],
    },
    status: query.published === "1" ? "published" : "draft",
    published_at: null,
    unpublished_at: null,
    deleted_at: null,
    delete_after: null,
    created_at: now,
    updated_at: now,
    profileImageUrl: avatarUrl,
    bannerImageUrl: null,
    products,
  };

  let content: React.ReactNode;
  if (page === "storefront") {
    content = (
      <div className="dashboard-page-content">
        <PaymentSetupWarning />
        <StorefrontEditor initialStorefront={storefront} />
      </div>
    );
  } else if (page === "products") {
    content = (
      <div className="dashboard-page-content">
        <ProductManager
          storefrontId={storefront?.id ?? null}
          storefrontUsername={storefront?.username ?? null}
          storefrontStatus={storefront?.status ?? null}
          initialProducts={products}
          subcategoryOptions={Object.entries(PRODUCT_SUBCATEGORIES).flatMap(([category, names]) =>
            names.map((name) => ({ category, name })),
          )}
          paidProductLimit={null}
          freeProductLimit={null}
          initialFreeListingCount={1}
          initialPaidListingCount={3}
        />
        <BundleOfferManager
          initialTiers={query.bundles === "none" ? [] : [{ minQuantity: 2, discountPercent: 10 }, { minQuantity: 3, discountPercent: 20 }]}
          initialEnabled={query.bundles !== "off"}
          activePaidProductCount={products.filter((product) => product.isActive && !product.isFree).length}
          available
        />
      </div>
    );
  } else if (page === "profile") {
    content = (
      <div className="dashboard-page-content">
        <header className="dashboard-page-heading">
          <div>
            <span className="eyebrow">Creator account</span>
            <h1>My Profile</h1>
            <p>Manage your creator identity, profile picture and social links.</p>
          </div>
        </header>
        <ProfileEditor profile={profile} avatarUrl={avatarUrl} />
      </div>
    );
  } else if (page === "settings") {
    content = (
      <div className="dashboard-page-content">
        <header className="dashboard-page-heading">
          <div>
            <span className="eyebrow">Account</span>
            <h1>Settings</h1>
            <p>Manage your account details, sign-in security and communication preferences.</p>
          </div>
        </header>
        <div className="dashboard-stack">
          <RazorpayConnectionCard
            readiness={getRazorpayApplicationReadiness("FOUR_PERCENT")}
            connection={null}
            applicationKey="FOUR_PERCENT"
            creatorEmail="aanya@example.com"
            initialBusinessName="Aanya Mehra"
            statusMessage={undefined}
            statusServiceAvailable
          />
          <AccountBasicsForm email="aanya@example.com" />
          <PasswordChangeForm email="aanya@example.com" providers={["email"]} />
          <NotificationPreferencesForm profile={profile} />
          <AccountDeletionForm />
        </div>
      </div>
    );
  } else if (page === "reviews") {
    content = (
      <CreatorReviews
        reviews={empty ? [] : [
          ["Priya S.", 5, "Exactly what I needed to get back into a daily drawing habit.", "p1", null],
          ["Rohan K.", 4, "Clear and practical. Would love a second volume.", "p1", null],
          ["Spam Account", 1, "Visit my site for cheap presets!!!", "p2", "open"],
          ["Meera", 5, "", "p2", null],
        ].map(([reviewerName, rating, body, productId, reportStatus], index) => ({
          id: `review-${index}`,
          productId: productId as string,
          productName: productId === "p1" ? "Sketch Daily: 30-Day Drawing Workbook" : "Monsoon Light Lightroom Presets",
          productUrl: `/aanya/product/${productId}`,
          reviewerName: reviewerName as string,
          rating: rating as number,
          body: body as string,
          status: "published" as const,
          submittedAt: new Date(Date.UTC(2026, 10, 24 - index * 2)).toISOString(),
          reportStatus: reportStatus as "open" | null,
        }))}
      />
    );
  } else if (page === "events" || page === "events-form") {
    // ?page=events (&plan=free) | ?page=events-form&type=workshop|live_show|service
    const sampleBookings = [
      ["Watercolour basics", "Priya S.", 3, "event"],
      ["Portfolio review", "Rohan K.", 4, "service"],
      ["Live sketch show", "Meera", 9, "event"],
    ].map(([title, customerName, days, bookingType], index) => ({
      id: `booking-${index}`,
      reference: `BK-1A2B3C4${index}`,
      bookingType: bookingType as "event" | "service",
      title: title as string,
      format: "online" as const,
      customerName: customerName as string,
      customerEmail: "customer@example.com",
      startsAt: new Date(Date.UTC(2026, 11, 1 + Number(days), 12, 30)).toISOString(),
      endsAt: new Date(Date.UTC(2026, 11, 1 + Number(days), 14, 0)).toISOString(),
      timezone: "Asia/Kolkata",
      status: "confirmed",
      refundStatus: "none",
      amountPaise: 49900,
      meetingStatus: "ready",
    }));
    const body = page === "events" ? (
      <>
        {query.plan === "free" ? <ProLockedNotice /> : null}
        <AnalyticsCards analytics={{ totalBookings: 42, successfulBookings: 38, completedBookings: 21, cancelledBookings: 4, upcomingBookings: 17, upcomingEvents: 3, grossRevenuePaise: 2_456_000, refundsDuePaise: 99_800, refundedPaise: 49_900, commissionPaise: 0 }} />
        <div className="events-overview-grid">
          <section><div className="events-section-heading"><h2>Next up</h2></div><UpcomingBookings bookings={empty ? [] : sampleBookings} /></section>
          <section><div className="events-section-heading"><h2>Create</h2></div><CreateChoices disabled={query.plan === "free"} /></section>
        </div>
      </>
    ) : query.type === "service" ? <ServiceForm /> : (
      <EventForm eventType={query.type === "live_show" ? "live_show" : "workshop"} storefrontId="preview-store" coverImageUrl={null} hasPaidBookings={false} />
    );
    content = (
      <div className="dashboard-page-content events-section">
        <header className="dashboard-page-heading events-heading">
          <div>
            <span className="eyebrow">Pro Creator</span>
            <h1>Events</h1>
            <p>Online workshops, live shows and one-to-one sessions, paid straight to your Razorpay account.</p>
          </div>
        </header>
        <EventsSubnav />
        {body}
      </div>
    );
  } else if (page === "gifts") {
    // ?plan=free shows the locked state; ?gifts=off hides the section.
    const giftRows = empty ? [] : [
      ["Priya S.", false, 20000, "Your workbook got me drawing every day again. Thank you!"],
      [null, true, 5000, "Keep going ✨"],
      ["Rohan K.", false, 100000, null],
      ["Meera", false, 10000, "For the next coffee while you make more presets."],
    ].map(([sender, anonymous, amount, message], index) => ({
      id: `gift-${index}`,
      created_at: new Date(Date.UTC(2026, 10, 28 - index * 2, 6 + index)).toISOString(),
      paid_at: new Date(Date.UTC(2026, 10, 28 - index * 2, 6 + index)).toISOString(),
      sender,
      sender_email: anonymous ? null : "supporter@example.com",
      is_anonymous: anonymous,
      amount_paise: amount,
      currency: "INR",
      message,
      status: "paid",
    }));
    content = (
      <GiftsReceived
        isPro={query.plan !== "free"}
        enabled={query.gifts !== "off"}
        paymentsReady
        storefrontUrl="/aanya"
        environment="live"
        filters={parseGiftFilters(query)}
        view={parseGiftsView({
          summary: { paid_count: giftRows.length, gross_paise: giftRows.reduce((total, row) => total + Number(row.amount_paise), 0), commission_paise: 0, checkout_count: giftRows.length + 2 },
          total: giftRows.length,
          gifts: giftRows,
        })}
      />
    );
  } else if (page === "billing") {
    // ?billing=none|pending|active|cancelling|failed|ended&mode=test|live&reconnect=1
    const billingState = query.billing ?? "none";
    const start = new Date(Date.UTC(2026, 10, 12, 9)).toISOString();
    const end = new Date(Date.UTC(2026, 11, 12, 9)).toISOString();
    const subscriptionRow = billingState === "none" ? null : {
      status: { pending: "pending", active: "active", cancelling: "active", failed: "past_due", ended: "cancelled" }[billingState] ?? "active",
      environment: query.mode === "test" ? "test" : "live",
      current_period_start: billingState === "pending" ? null : start,
      current_period_end: billingState === "pending" ? null : end,
      cancel_at_period_end: billingState === "cancelling",
      paid_count: billingState === "pending" ? 0 : 1,
      created_at: start,
      grants_pro: ["active", "cancelling", "failed"].includes(billingState),
    };
    const isPro = ["active", "cancelling", "failed"].includes(billingState);
    content = (
      <ProBilling
        environment={query.mode === "test" ? "test" : "live"}
        available={query.available !== "0"}
        price={query.available === "0" ? null : "₹3,538.82"}
        currentPlan={isPro ? "pro_creator" : "creator"}
        platformFee={isPro ? 0 : 4}
        reconnectRequired={query.reconnect === "1"}
        state={parseProBillingState({
          subscription: subscriptionRow,
          payments: isPro || billingState === "ended" ? [
            { payment_id: "pay_PqR8aBcDeFgH34", amount_paise: 353882, currency: "INR", status: "captured", paid_at: start, created_at: start },
            ...(billingState === "failed" ? [{ payment_id: "pay_PqS1zYxWvU98", amount_paise: 353882, currency: "INR", status: "failed", paid_at: null, created_at: end }] : []),
          ] : [],
          base_plan: "creator",
          billing_test_account: query.testAccount === "1",
        })}
      />
    );
  } else if (page === "orders") {
    const buyers = [
      ["Priya Sharma", "priya.s@example.com"],
      ["Rohan Kulkarni", "rohan.k@example.com"],
      ["Meera Iyer", "meera@example.com"],
      ["Arjun Nair", "arjun.nair@example.com"],
      ["Sneha Patil", "sneha.p@example.com"],
    ];
    const rows = empty ? [] : buyers.map(([name, email], index) => ({
      order_id: `85ab1e94-38c3-4f4f-a20d-fc2f9192b3${10 + index}`,
      order_number: `CL-1000${42 - index}`,
      created_at: new Date(Date.UTC(2026, 10, 28 - index, 9 + index, 15)).toISOString(),
      paid_at: index === 3 ? null : new Date(Date.UTC(2026, 10, 28 - index, 9 + index, 16)).toISOString(),
      customer_name: name,
      customer_email: email,
      amount_paise: [69800, 29900, 158600, 49900, 34900][index],
      currency: "INR",
      display_status: ["paid", "paid", "paid", "failed", "refunded"][index],
      fulfillment_status: index === 3 ? "pending" : "ready",
      item_count: [2, 1, 4, 1, 1][index],
      products: [{ product_id: "p1", name: ["Colour Theory Mini Course Notes", "Monsoon Light Lightroom Presets", "Sketch Daily: 30-Day Drawing Workbook", "Sketch Daily: 30-Day Drawing Workbook", "Ink & Wash Brush Pack"][index], line_total_paise: 19900 }],
      total_count: 57,
    }));
    const filters = parseOrderFilters({ ...query, page: query.p });
    if (query.order) {
      const detail = parseOrderDetailRow([{
        ...rows[0],
        environment: "live",
        subtotal_paise: 69800,
        order_status: "paid",
        payment_status: "captured",
        razorpay_order_id: "order_PqR7sT9uVwXy12",
        razorpay_payment_id: "pay_PqR8aBcDeFgH34",
        refund_amount_paise: null,
        platform_commission_amount_paise: 2792,
        email_status: "delivered",
        email_delivered_at: rows[0]?.paid_at,
        items: [
          { order_item_id: "i1", product_id: "p5", name: "Colour Theory Mini Course Notes", category: "Education & Learning", original_price_paise: null, unit_price_paise: 19900, quantity: 1, line_total_paise: 19900, delivery_status: "ready", download_count: 1, max_downloads: 3, expires_at: "2026-12-05T09:16:00Z", entitlement_status: "active" },
          { order_item_id: "i2", product_id: "p1", name: "Sketch Daily: 30-Day Drawing Workbook", category: "Education & Learning", original_price_paise: 79900, unit_price_paise: 49900, quantity: 1, line_total_paise: 49900, delivery_status: "ready", download_count: 3, max_downloads: 3, expires_at: "2026-12-05T09:16:00Z", entitlement_status: "active" },
        ],
        activity: [{ type: "download_links_resent", created_at: "2026-11-28T14:02:00Z" }],
      }]);
      content = detail ? <CreatorOrderDetail order={detail} resend={query.resend as ResendOutcome | undefined} /> : null;
    } else {
      const list = parseOrderListRows(rows);
      content = <CreatorOrders orders={list.orders} total={list.total} filters={filters} environment="live" />;
    }
  } else if (page === "help") {
    content = <DashboardHelpPage />;
  } else if (page === "instagram" || page === "auto-dm") {
    content = (
      <AutoDm
        isPro={query.pro !== "0"}
        entry={query.joined === "1" ? { instagramUsername: "aanya.draws", useCase: null, status: "waiting", createdAt: "2026-11-28T10:00:00.000Z" } : null}
        creatorName="Aanya Mehra"
        email="aanya@example.com"
      />
    );
  } else {
    content = (
      <DashboardOverview
        name="Aanya Mehra"
        avatarUrl={avatarUrl}
        storefront={storefront ? { status: storefront.status, username: storefront.username } : null}
        razorpayNeedsAttention={false}
        showOnboardingCard={!empty}
        onboardingCompletedCount={empty ? 0 : 4}
        salesPeriod="last_28_days"
        salesOverview={empty ? { revenue: "₹0.00", sales: "0" } : { revenue: "₹12,480.00", sales: "26" }}
        entitlements={entitlements}
        profileUsername="aanya"
        profileBio={profile.bio}
        productCount={products.length}
        usernameMessage=""
        reviewSummary={empty ? { count: 0, average: null } : { count: 12, average: 4.6 }}
        checklist={[
          { label: "Add your display name", complete: true },
          { label: "Choose a unique username", complete: true },
          { label: "Write a short bio", complete: true },
          { label: "Upload a profile picture", complete: !empty },
          { label: "Add a website or social link", complete: false },
        ]}
      />
    );
  }

  return (
    <DashboardShell creatorName="Aanya Mehra" email="aanya@example.com" avatarUrl={avatarUrl} isAdmin={false}>
      {content}
    </DashboardShell>
  );
}
