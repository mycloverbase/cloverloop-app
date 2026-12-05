"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  CalendarClock,
  Check,
  CreditCard,
  Download,
  Edit3,
  Eye,
  FileImage,
  GraduationCap,
  Package,
  Plus,
  Power,
  Star,
  Trash2,
  Video,
  X,
} from "lucide-react";
import {
  createProductDraftAction,
  deleteProductAction,
  prepareProductFileUploadAction,
  saveProductAction,
  saveProductMediaAction,
  setProductCompareAtPriceAction,
  setProductFeaturedAction,
} from "@/app/dashboard/products/actions";
import { discountPercent } from "@/lib/cart/cart";
import { ImageCropUploader } from "@/components/storefront/image-crop-uploader";
import { StorefrontProductCard } from "@/components/storefront/storefront-product-card";
import { AsyncActionButton } from "@/components/pending-action-button";
import {
  PRODUCT_FILE_ACCEPT,
  validateProductFileMetadata,
} from "@/lib/storefront/product-files";
import { PRODUCT_CATEGORIES, PRODUCT_SUBCATEGORIES } from "@/lib/storefront/product-categories";
import { uploadProductFile } from "@/lib/storefront/product-upload";
import { parseProductVideoUrl, type ProductImageMedia, type ProductMedia } from "@/lib/storefront/product-media";
import type { CreatorStorefrontProduct, StorefrontSubcategoryOption } from "@/lib/storefront/types";

type ProductForm = {
  id: string | null;
  name: string;
  description: string;
  category: string;
  subcategory: string;
  isCustomSubcategory: boolean;
  coverImagePath: string | null;
  coverImageUrl: string | null;
  images: ProductImageMedia[];
  videoUrl: string;
  isFree: boolean;
  productType: ProductTypeOption;
  price: string;
  compareAtPrice: string;
  isActive: boolean;
  fileName: string | null;
  fileSize: number | null;
  fileMimeType: string | null;
  file: File | null;
  firstListedAt: string | null;
  countedAsFree: boolean;
  countedAsPaid: boolean;
  createdAt: string | null;
};

type ProductTypeOption = "digital" | "course" | "subscription" | "session";
type ProductField = "name" | "description" | "category" | "subcategory" | "price" | "compareAtPrice" | "file";
const CUSTOM_SUBCATEGORY = "__add_custom_subcategory__";

const productTypes: {
  id: ProductTypeOption;
  name: string;
  description: string;
  icon: typeof Package;
  available: boolean;
}[] = [
  { id: "digital", name: "Digital Product", description: "Sell downloadable files such as PDFs, eBooks, music, templates, images and documents.", icon: Package, available: true },
  { id: "course", name: "Course", description: "Sell structured educational content and learning materials.", icon: GraduationCap, available: false },
  { id: "subscription", name: "Subscription", description: "Offer recurring access to exclusive content or resources.", icon: BookOpen, available: false },
  { id: "session", name: "Book 1:1 Session", description: "Allow customers to book consultations, coaching sessions or appointments.", icon: CalendarClock, available: false },
];

type ProductManagerProps = {
  storefrontId: string | null;
  storefrontUsername: string | null;
  storefrontStatus: string | null;
  initialProducts: CreatorStorefrontProduct[];
  subcategoryOptions: StorefrontSubcategoryOption[];
  paidProductLimit: number | null;
  freeProductLimit: number | null;
  initialFreeListingCount: number;
  initialPaidListingCount: number;
  onCreateStarted?: () => void;
  onProductSaved?: (product: CreatorStorefrontProduct) => void;
  onProductDeleted?: (productId: string) => void;
  onFirstPaidProductCreated?: () => void;
};

function blankForm(): ProductForm {
  return {
    id: null,
    name: "",
    description: "",
    category: "",
    subcategory: "",
    isCustomSubcategory: false,
    coverImagePath: null,
    coverImageUrl: null,
    images: [],
    videoUrl: "",
    isFree: false,
    productType: "digital",
    price: "",
    compareAtPrice: "",
    isActive: false,
    fileName: null,
    fileSize: null,
    fileMimeType: null,
    file: null,
    firstListedAt: null,
    countedAsFree: false,
    countedAsPaid: false,
    createdAt: null,
  };
}

function formFromProduct(product: CreatorStorefrontProduct): ProductForm {
  const images = product.media.filter((item): item is ProductImageMedia => item.type === "image");
  const video = product.media.find((item) => item.type === "video");
  const formImages = images.length
    ? images
    : product.coverImagePath && product.coverImageUrl
      ? [{ type: "image" as const, path: product.coverImagePath, url: product.coverImageUrl, position: 1 }]
      : [];
  return {
    ...blankForm(),
    id: product.id,
    name: product.name,
    description: product.description,
    category: product.category ?? "",
    subcategory: product.subcategory ?? "",
    coverImagePath: product.coverImagePath,
    coverImageUrl: product.coverImageUrl,
    images: formImages,
    videoUrl: video?.originalUrl ?? "",
    isFree: product.isFree,
    productType: "digital",
    price: product.isFree ? "" : (product.pricePaise / 100).toFixed(2),
    compareAtPrice: product.compareAtPricePaise ? (product.compareAtPricePaise / 100).toFixed(2) : "",
    isActive: product.isActive,
    fileName: product.fileName,
    fileSize: product.fileSize,
    fileMimeType: product.fileMimeType,
    firstListedAt: product.firstListedAt,
    countedAsFree: product.countedAsFree,
    countedAsPaid: product.countedAsPaid,
    createdAt: product.createdAt,
  };
}

function parsePrice(value: string): number | null {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim())) return null;
  const price = Number(value);
  const pricePaise = Math.round(price * 100);
  return Number.isSafeInteger(pricePaise) && pricePaise > 0 ? pricePaise : null;
}

function rupeePrice(pricePaise: number) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(pricePaise / 100);
}

function PricingPreview({
  price,
  compareAtPrice,
  disabled,
  onRemoveDiscount,
}: {
  price: string;
  compareAtPrice: string;
  disabled: boolean;
  onRemoveDiscount: () => void;
}) {
  const pricePaise = price.trim() ? parsePrice(price) : null;
  const compareAtPaise = compareAtPrice.trim() ? parsePrice(compareAtPrice) : null;
  if (!compareAtPrice.trim()) {
    return pricePaise ? (
      <p className="product-price-preview" aria-live="polite">Buyers pay <strong>{rupeePrice(pricePaise)}</strong>. No discount shown.</p>
    ) : null;
  }
  if (compareAtPaise === null) {
    return <p className="product-price-preview is-invalid" aria-live="polite">Enter the original price as a positive amount, for example 999.</p>;
  }
  if (pricePaise === null) {
    return <p className="product-price-preview is-invalid" aria-live="polite">Enter a selling price above ₹0 to calculate the discount.</p>;
  }
  const percent = discountPercent(pricePaise, compareAtPaise);
  if (compareAtPaise <= pricePaise || percent === null) {
    return (
      <p className="product-price-preview is-invalid" aria-live="polite">
        The original price must be higher than the selling price.{" "}
        <button type="button" className="product-price-remove" onClick={onRemoveDiscount} disabled={disabled}>Remove discount</button>
      </p>
    );
  }
  return (
    <p className="product-price-preview has-discount" aria-live="polite">
      <span className="product-price-preview-label">Buyers see</span>
      <s aria-label={`Original price ${rupeePrice(compareAtPaise)}`}>{rupeePrice(compareAtPaise)}</s>
      <strong>{rupeePrice(pricePaise)}</strong>
      <span className="product-price-preview-badge">{percent}% OFF</span>
      <button type="button" className="product-price-remove" onClick={onRemoveDiscount} disabled={disabled}>Remove discount</button>
    </p>
  );
}

function formatFileSize(size: number | null) {
  if (size === null) return "";
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function ProductManager({
  storefrontId,
  storefrontUsername,
  storefrontStatus,
  initialProducts,
  subcategoryOptions,
  paidProductLimit,
  freeProductLimit,
  initialFreeListingCount,
  initialPaidListingCount,
  onCreateStarted,
  onProductSaved,
  onProductDeleted,
  onFirstPaidProductCreated,
}: ProductManagerProps) {
  const router = useRouter();
  const [products, setProducts] = useState(initialProducts);
  const [productSearch, setProductSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [subcategoryFilter, setSubcategoryFilter] = useState("all");
  const [freeListingCount, setFreeListingCount] = useState(initialFreeListingCount);
  const [paidListingCount, setPaidListingCount] = useState(initialPaidListingCount);
  const [form, setForm] = useState<ProductForm | null>(null);
  const [preview, setPreview] = useState<CreatorStorefrontProduct | null>(null);
  const [error, setError] = useState("");
  const [formError, setFormError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<ProductField, string>>>({});
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [busyAction, setBusyAction] = useState<"save" | "toggle" | "feature" | "delete" | null>(null);
  const [mediaUploadBusy, setMediaUploadBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const busyRef = useRef(false);
  const formErrorRef = useRef<HTMLDivElement>(null);
  const productFormRef = useRef<HTMLFormElement>(null);
  const formScrollTarget = useRef<"top" | "editor" | null>(null);

  const canCreateLeadMagnet = freeProductLimit === null || freeListingCount < freeProductLimit;
  const canCreatePaidProduct = paidProductLimit === null || paidListingCount < paidProductLimit;
  const percentage = (count: number, limit: number) => Math.min(100, Math.round((count / limit) * 100));
  const listedPaidProductCount = products.filter((product) => !product.isFree).length;
  const featuredProductCount = products.filter((product) => product.isFeatured).length;
  const categoriesInProducts = [...new Set(products.map((product) => product.category))].sort();
  const filterCategories = [...new Set([...PRODUCT_CATEGORIES, ...categoriesInProducts])];
  const subcategoriesForForm = form
    ? [...new Set([
      ...(PRODUCT_SUBCATEGORIES[form.category] ?? []),
      ...subcategoryOptions
        .filter((option) => option.category === form.category)
        .map((option) => option.name),
    ])]
    : [];
  const subcategoriesForFilter = categoryFilter === "all"
    ? [...new Set(products.map((product) => product.subcategory))].sort()
    : [...new Set(products
      .filter((product) => product.category === categoryFilter)
      .map((product) => product.subcategory))].sort();
  const filteredProducts = products.filter((product) =>
    (categoryFilter === "all" || product.category === categoryFilter) &&
    (subcategoryFilter === "all" || product.subcategory === subcategoryFilter) &&
    `${product.name} ${product.description}`.toLowerCase().includes(productSearch.trim().toLowerCase()),
  );
  const videoPreview = form?.videoUrl.trim() ? parseProductVideoUrl(form.videoUrl) : null;

  useEffect(() => {
    if (!form || !formScrollTarget.current) return;
    const scrollTarget = formScrollTarget.current;
    formScrollTarget.current = null;
    window.requestAnimationFrame(() => {
      if (scrollTarget === "top") {
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      const heading = productFormRef.current?.querySelector<HTMLElement>(".product-editor-heading");
      if (!heading) return;
      const stickyHeader = document.querySelector<HTMLElement>(".dashboard-topbar");
      const topOffset = Math.max(stickyHeader?.getBoundingClientRect().bottom ?? 0, 0) + 12;
      const scrollDistance = heading.getBoundingClientRect().top - topOffset;
      if (Math.abs(scrollDistance) > 1) window.scrollBy({ top: scrollDistance, behavior: "smooth" });
    });
  }, [form]);

  function startCreate() {
    setError("");
    setFormError("");
    setFieldErrors({});
    setFeedback("");
    formScrollTarget.current = "editor";
    setForm(blankForm());
    onCreateStarted?.();
  }

  function startEdit(product: CreatorStorefrontProduct) {
    setError("");
    setFormError("");
    setFieldErrors({});
    setFeedback("");
    formScrollTarget.current = "top";
    setForm(formFromProduct(product));
  }

  function closeForm() {
    formScrollTarget.current = null;
    setForm(null);
    setError("");
    setFormError("");
    setFieldErrors({});
    setUploadProgress(null);
  }

  function patchForm(update: Partial<ProductForm>) {
    setForm((current) => current ? { ...current, ...update } : current);
    setFormError("");
    setFieldErrors((current) => {
      const next = { ...current };
      if ("name" in update) delete next.name;
      if ("description" in update) delete next.description;
      if ("category" in update) delete next.category;
      if ("subcategory" in update) delete next.subcategory;
      if ("price" in update || "isFree" in update) delete next.price;
      if ("compareAtPrice" in update || "price" in update || "isFree" in update) delete next.compareAtPrice;
      if ("file" in update) delete next.file;
      return next;
    });
  }

  function rejectForm(message: string, field?: ProductField) {
    setFormError(message);
    if (field) {
      setFieldErrors((current) => ({ ...current, [field]: message }));
      window.requestAnimationFrame(() => {
        const element = document.querySelector<HTMLElement>(`[data-product-field="${field}"]`);
        element?.scrollIntoView({ behavior: "smooth", block: "center" });
        element?.focus({ preventScroll: true });
      });
    } else {
      setFieldErrors({});
      window.requestAnimationFrame(() => formErrorRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }));
    }
  }

  async function saveForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current) return;
    if (!form) return;
    if (mediaUploadBusy) {
      rejectForm("Wait for product image uploads to finish before saving.");
      return;
    }
    if (!storefrontId) {
      rejectForm("Create and save your storefront before adding products.");
      return;
    }
    if (storefrontStatus === "deletion_pending") {
      rejectForm("This storefront is scheduled for deletion and cannot be changed.");
      return;
    }
    if (form.productType !== "digital") {
      rejectForm("This product type is not available yet. Choose Digital Product to create a downloadable listing.");
      return;
    }
    if (!form.name.trim() || form.name.trim().length > 100) {
      rejectForm("Product name is required. Enter a name of 100 characters or fewer before saving.", "name");
      return;
    }
    if (!form.description.trim() || form.description.trim().length > 5000) {
      rejectForm("Product description is required and must be 5,000 characters or fewer.", "description");
      return;
    }
    if (!form.category.trim() || form.category.trim().length > 50) {
      rejectForm("Product category is required. Choose a category before saving.", "category");
      return;
    }
    if (!form.subcategory.trim() || form.subcategory.trim().length > 80) {
      rejectForm("Product subcategory is required. Choose or enter a subcategory before saving.", "subcategory");
      return;
    }
    const pricePaise = form.isFree ? 0 : parsePrice(form.price);
    if (!form.isFree && pricePaise === null) {
      rejectForm("Enter a valid selling price in INR, greater than ₹0 with up to two decimal places.", "price");
      return;
    }
    const compareAtPricePaise = form.isFree || !form.compareAtPrice.trim() ? null : parsePrice(form.compareAtPrice);
    if (!form.isFree && form.compareAtPrice.trim() && (compareAtPricePaise === null || compareAtPricePaise <= (pricePaise ?? 0))) {
      rejectForm("The original price must be higher than the selling price, or left empty.", "compareAtPrice");
      return;
    }
    if (form.videoUrl.trim()) {
      const video = parseProductVideoUrl(form.videoUrl);
      if (!video.ok) {
        rejectForm(video.message);
        return;
      }
    }
    if (
      ((form.isFree && !form.countedAsFree && freeProductLimit !== null && freeListingCount >= freeProductLimit) ||
        (!form.isFree && !form.countedAsPaid && paidProductLimit !== null && paidListingCount >= paidProductLimit))
    ) {
      rejectForm(form.isFree
        ? "You have reached the Lead Magnet listing limit on your current plan. Upgrade to Creator to add more listings."
        : "You have reached the Paid Product listing limit on your current plan. Upgrade to Creator to add more listings.");
      return;
    }
    if (!form.id && !form.file) {
      rejectForm("Please upload a product file before saving.", "file");
      return;
    }
    const fileMetadata = form.file
      ? validateProductFileMetadata(form.file.name, form.file.size, form.file.type)
      : null;
    if (fileMetadata && !fileMetadata.ok) {
      rejectForm(fileMetadata.message, "file");
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setBusyAction("save");
    setError("");
    setFormError("");
    setFieldErrors({});
    setFeedback("");
    try {
      const input = {
        name: form.name.trim(),
        description: form.description.trim(),
        category: form.category.trim(),
        subcategory: form.subcategory.trim(),
        isFree: form.isFree,
        pricePaise: pricePaise ?? 0,
        coverImagePath: form.images[0]?.path ?? null,
        isActive: form.isActive,
      };
      let productId = form.id;
      if (!productId) {
        const draft = await createProductDraftAction(storefrontId, input);
        if (!draft.ok || !draft.productId) {
          rejectForm(draft.ok ? "The product draft could not be created. Please try again." : draft.message);
          return;
        }
        productId = draft.productId;
        patchForm({ id: productId });
      }

      if (form.file && fileMetadata?.ok) {
        const uploadSlot = await prepareProductFileUploadAction(
          productId,
          fileMetadata.value.fileName,
          fileMetadata.value.size,
          fileMetadata.value.mimeType,
        );
        if (!uploadSlot.ok || !uploadSlot.uploadPath) {
          rejectForm(uploadSlot.ok ? "A secure upload could not be started. Please try again." : uploadSlot.message);
          return;
        }
        setUploadProgress(0);
        await uploadProductFile(form.file, uploadSlot.uploadPath, fileMetadata.value, setUploadProgress);
      }

      const result = await saveProductAction(productId, input);
      if (!result.ok) {
        rejectForm(result.message);
        return;
      }
      const mediaResult = await saveProductMediaAction(productId, {
        imagePaths: form.images.map((image) => image.path),
        videoUrl: form.videoUrl,
      });
      if (!mediaResult.ok) {
        rejectForm(mediaResult.message);
        return;
      }
      const compareAtResult = await setProductCompareAtPriceAction(productId, compareAtPricePaise);
      if (!compareAtResult.ok) {
        rejectForm(compareAtResult.message, "compareAtPrice");
        return;
      }
      const savedMedia: ProductMedia[] = form.images.map((image, index) => ({
        ...image,
        position: index + 1,
      }));
      if (form.videoUrl.trim()) {
        const video = parseProductVideoUrl(form.videoUrl);
        if (video.ok) savedMedia.push({ ...video.value, position: savedMedia.length + 1 });
      }
      const now = new Date().toISOString();
      const saved: CreatorStorefrontProduct = {
        id: productId,
        storefrontId,
        name: input.name,
        description: input.description,
        category: input.category,
        subcategory: input.subcategory,
        productType: "digital",
        isFree: input.isFree,
        pricePaise: input.pricePaise,
        compareAtPricePaise,
        coverImagePath: input.coverImagePath,
        coverImageUrl: form.images[0]?.url ?? null,
        media: savedMedia,
        isActive: input.isActive,
        isFeatured: products.find((item) => item.id === productId)?.isFeatured ?? false,
        fileName: form.file ? fileMetadata?.ok ? fileMetadata.value.fileName : form.file.name : form.fileName,
        fileSize: form.file ? form.file.size : form.fileSize,
        fileMimeType: form.file ? fileMetadata?.ok ? fileMetadata.value.mimeType : form.file.type : form.fileMimeType,
        firstListedAt: form.firstListedAt ?? now,
        countedAsFree: form.countedAsFree || input.isFree,
        countedAsPaid: form.countedAsPaid || !input.isFree,
        createdAt: form.createdAt ?? now,
      };
      onProductSaved?.(saved);
      if (
        saved.isActive &&
        !saved.isFree &&
        !products.some((product) => product.isActive && !product.isFree && product.pricePaise > 0)
      ) {
        onFirstPaidProductCreated?.();
      }
      setProducts((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
      if (!form.countedAsFree && saved.countedAsFree) setFreeListingCount((count) => count + 1);
      if (!form.countedAsPaid && saved.countedAsPaid) setPaidListingCount((count) => count + 1);
      setForm(null);
      setUploadProgress(null);
      setFeedback(result.message);
      router.refresh();
    } catch (saveError) {
      console.error("Could not save product in the dashboard.", saveError);
      rejectForm(saveError instanceof Error ? saveError.message : "The product could not be saved. Please try again.");
    } finally {
      busyRef.current = false;
      setBusy(false);
      setBusyAction(null);
    }
  }

  async function toggleActive(product: CreatorStorefrontProduct) {
    if (busyRef.current) return;
    if (!product.fileName) {
      setError("Upload a product file before activating this product.");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setBusyAction("toggle");
    setError("");
    setFeedback("");
    try {
      const result = await saveProductAction(product.id, {
        name: product.name,
        description: product.description,
        category: product.category,
        subcategory: product.subcategory,
        isFree: product.isFree,
        pricePaise: product.pricePaise,
        coverImagePath: product.coverImagePath,
        isActive: !product.isActive,
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      const updatedProduct = { ...product, isActive: !product.isActive };
      if (
        updatedProduct.isActive &&
        !updatedProduct.isFree &&
        updatedProduct.pricePaise > 0 &&
        !products.some((item) =>
          item.id !== updatedProduct.id && item.isActive && !item.isFree && item.pricePaise > 0,
        )
      ) {
        onFirstPaidProductCreated?.();
      }
      onProductSaved?.(updatedProduct);
      setProducts((current) => current.map((item) => item.id === product.id ? updatedProduct : item));
      setFeedback(result.message);
      router.refresh();
    } catch (actionError) {
      console.error("Could not update product status.", actionError);
      setError("Product status could not be updated. Check your connection and try again.");
    } finally {
      busyRef.current = false;
      setBusy(false);
      setBusyAction(null);
    }
  }

  async function toggleFeatured(product: CreatorStorefrontProduct) {
    if (busyRef.current) return;
    if (!product.isFeatured && featuredProductCount >= 2) {
      setError("You can feature up to 2 products at a time.");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setBusyAction("feature");
    setError("");
    setFeedback("");
    try {
      const isFeatured = !product.isFeatured;
      const result = await setProductFeaturedAction(product.id, isFeatured);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      const updatedProduct = { ...product, isFeatured };
      onProductSaved?.(updatedProduct);
      setProducts((current) => current.map((item) => item.id === product.id ? updatedProduct : item));
      setFeedback(result.message);
      router.refresh();
    } catch (actionError) {
      console.error("Could not update featured product status.", actionError);
      setError("The featured product setting could not be updated. Check your connection and try again.");
    } finally {
      busyRef.current = false;
      setBusy(false);
      setBusyAction(null);
    }
  }

  async function deleteProduct(product: CreatorStorefrontProduct) {
    if (busyRef.current) return;
    if (!window.confirm(`Delete "${product.name}"? This removes it from your storefront.`)) return;
    busyRef.current = true;
    setBusy(true);
    setBusyAction("delete");
    setError("");
    setFeedback("");
    try {
      const result = await deleteProductAction(product.id);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setProducts((current) => current.filter((item) => item.id !== product.id));
      onProductDeleted?.(product.id);
      setFeedback(result.message);
      router.refresh();
    } catch (actionError) {
      console.error("Could not delete product.", actionError);
      setError("The product could not be deleted. Check your connection and try again.");
    } finally {
      busyRef.current = false;
      setBusy(false);
      setBusyAction(null);
    }
  }

  function updateProductImage(slot: number, path: string, url: string) {
    if (!form) return;
    const images = [...form.images];
    if (images[slot]) {
      images[slot] = { type: "image", path, url, position: slot + 1 };
    } else if (images.length < 4) {
      images.push({ type: "image", path, url, position: images.length + 1 });
    } else {
      setFormError("A product can have up to 4 images.");
      return;
    }
    patchForm({
      images,
      coverImagePath: images[0]?.path ?? null,
      coverImageUrl: images[0]?.url ?? null,
    });
  }

  function removeProductImage(index: number) {
    if (!form) return;
    const images = form.images.filter((_, imageIndex) => imageIndex !== index)
      .map((image, position) => ({ ...image, position: position + 1 }));
    patchForm({
      images,
      coverImagePath: images[0]?.path ?? null,
      coverImageUrl: images[0]?.url ?? null,
    });
  }

  function moveProductImage(index: number, direction: -1 | 1) {
    if (!form) return;
    const destination = index + direction;
    if (destination < 0 || destination >= form.images.length) return;
    const images = [...form.images];
    [images[index], images[destination]] = [images[destination], images[index]];
    const positioned = images.map((image, position) => ({ ...image, position: position + 1 }));
    patchForm({
      images: positioned,
      coverImagePath: positioned[0]?.path ?? null,
      coverImageUrl: positioned[0]?.url ?? null,
    });
  }

  return (
    <div className="product-manager">
      <header className="product-manager-heading">
        <div>
          <span className="dashboard-eyebrow">Creator dashboard</span>
          <h1>Products</h1>
          <p>Manage digital products displayed on your public storefront.</p>
        </div>
        <div className="product-manager-heading-actions">
          {storefrontUsername && storefrontStatus === "published" ? (
            <Link className="dashboard-small-button" href={`/${storefrontUsername}`} target="_blank">
              View storefront
            </Link>
          ) : null}
          <button
            className="dashboard-small-button"
            type="button"
            onClick={startCreate}
            disabled={!storefrontId || storefrontStatus === "deletion_pending" || busy}
          >
            <Plus size={16} aria-hidden="true" /> Add product
          </button>
        </div>
      </header>

      <section className="product-usage-grid" aria-label="Product listing allowance">
        <article className="product-usage-card">
          <div className="product-usage-heading">
            <span className="product-usage-icon"><CreditCard size={17} aria-hidden="true" /></span>
            <div><strong>Paid products</strong><span>{listedPaidProductCount} listed</span></div>
          </div>
          {paidProductLimit !== null ? <div className="product-usage-track" role="progressbar" aria-label="Paid Product listing allowance" aria-valuemin={0} aria-valuemax={paidProductLimit} aria-valuenow={Math.min(paidListingCount, paidProductLimit)}><span style={{ width: `${percentage(paidListingCount, paidProductLimit)}%` }} /></div> : null}
          <p>{paidProductLimit === null ? "Unlimited listings on your current plan." : `${paidListingCount}/${paidProductLimit} paid listing slot${paidProductLimit === 1 ? "" : "s"} used on your current plan.`}</p>
        </article>
        <article className="product-usage-card">
          <div className="product-usage-heading">
            <span className="product-usage-icon"><Download size={17} aria-hidden="true" /></span>
            <div><strong>Lead Magnets</strong><span>{freeProductLimit === null ? `${freeListingCount} listed` : `${freeListingCount}/${freeProductLimit}`}</span></div>
          </div>
          {freeProductLimit !== null ? <div className="product-usage-track" role="progressbar" aria-label="Lead Magnet listing allowance" aria-valuemin={0} aria-valuemax={freeProductLimit} aria-valuenow={Math.min(freeListingCount, freeProductLimit)}><span style={{ width: `${percentage(freeListingCount, freeProductLimit)}%` }} /></div> : null}
          <p>{freeProductLimit === null ? "Unlimited listings on your current plan." : `${freeProductLimit} Lead Magnet listing${freeProductLimit === 1 ? "" : "s"} available on your current plan.`}</p>
        </article>
        {(!canCreateLeadMagnet || !canCreatePaidProduct) ? (
          <div className="product-usage-warning" role="status">
            <AlertCircle size={18} aria-hidden="true" />
            <span>You have reached a product listing limit on your current plan. Upgrade to add more listings.</span>
            <Link href="/dashboard#creator-upgrade">View upgrade options</Link>
          </div>
        ) : null}
      </section>
      {!storefrontId ? (
        <div className="product-manager-empty">
          <h2>Set up your storefront first</h2>
          <p>Products are shown on your creator storefront. Save your storefront details before adding listings.</p>
          <Link className="dashboard-small-button" href="/dashboard/storefront">Set up storefront</Link>
        </div>
      ) : null}
      {storefrontStatus === "deletion_pending" ? (
        <div className="product-manager-alert" role="status">This storefront is scheduled for deletion; product changes are disabled.</div>
      ) : null}
      {error ? (
        <div className="product-manager-alert error" role="alert">
          {error}
          {error.includes("Upgrade to Creator") ? (
            <p><Link href="/dashboard#creator-upgrade">Upgrade to Creator</Link></p>
          ) : null}
        </div>
      ) : null}
      {feedback ? <div className="product-manager-alert success" role="status">{feedback}</div> : null}

      {form ? (
        <form ref={productFormRef} className="product-editor-panel product-creation-form" onSubmit={saveForm} noValidate>
          <div className="product-editor-heading">
            <div>
              <span className="dashboard-eyebrow">{form.id ? "Edit listing" : "New listing"}</span>
              <h2>{form.id ? "Update product" : "Add a product"}</h2>
            </div>
            <button type="button" className="dashboard-icon-button" onClick={closeForm} disabled={busy || mediaUploadBusy} aria-label="Close product form">
              <X size={17} aria-hidden="true" />
            </button>
          </div>
          {form.productType === "digital" ? (
            <section className="product-form-section product-content-section" aria-labelledby="product-content-title">
              <div className="product-form-section-heading">
                <span className="product-form-step">01</span>
                <div><h3 id="product-content-title">Product content</h3><p>Upload the file customers will receive.</p></div>
              </div>
              <div className="product-content-fields">
                <div className="product-file-field">
                  <label className="dashboard-field" htmlFor="product-file-upload">
                    <span>Product file <em>Required for new products</em></span>
                    <input
                      id="product-file-upload"
                      type="file"
                      accept={PRODUCT_FILE_ACCEPT}
                      onChange={(event) => patchForm({ file: event.target.files?.[0] ?? null })}
                      disabled={busy}
                      data-product-field="file"
                      aria-invalid={Boolean(fieldErrors.file)}
                      aria-describedby={fieldErrors.file ? "product-file-error" : "product-file-help"}
                    />
                    {form.fileName ? (
                      <small>Current file: {form.fileName}{form.fileSize !== null ? ` · ${formatFileSize(form.fileSize)}` : ""}</small>
                    ) : null}
                    {form.file ? <small>Selected file: {form.file.name} · {formatFileSize(form.file.size)}</small> : null}
                    <small id="product-file-help">PDF, MP3, DOC, DOCX and more. Maximum 100 MB.</small>
                    {fieldErrors.file ? <small id="product-file-error" className="product-field-error">{fieldErrors.file}</small> : null}
                  </label>
                  {uploadProgress !== null ? (
                    <div className="product-upload-progress" role="status" aria-live="polite">
                      <div><span>Uploading product file</span><strong>{uploadProgress}%</strong></div>
                      <progress max={100} value={uploadProgress} />
                    </div>
                  ) : null}
                </div>
              </div>
            </section>
          ) : null}
          <section className="product-form-section" aria-labelledby="product-information-title">
            <div className="product-form-section-heading">
              <span className="product-form-step">02</span>
              <div><h3 id="product-information-title">Product information</h3><p>Give your product a clear name and useful details.</p></div>
            </div>
            <div className="product-information-grid">
              <label className="dashboard-field">
                <span>Product name <em>Required</em></span>
                <input
                  maxLength={100}
                  value={form.name}
                  onChange={(event) => patchForm({ name: event.target.value })}
                  disabled={busy}
                  data-product-field="name"
                  aria-invalid={Boolean(fieldErrors.name)}
                  aria-describedby={fieldErrors.name ? "product-name-error" : undefined}
                />
                {fieldErrors.name ? <small id="product-name-error" className="product-field-error">{fieldErrors.name}</small> : null}
              </label>
              <label className="dashboard-field">
                <span>Product description <em>Required</em></span>
                <textarea
                  maxLength={5000}
                  rows={4}
                  value={form.description}
                  onChange={(event) => patchForm({ description: event.target.value })}
                  disabled={busy}
                  data-product-field="description"
                  aria-invalid={Boolean(fieldErrors.description)}
                  aria-describedby={fieldErrors.description ? "product-description-error" : "product-description-count"}
                />
                <small id="product-description-count">{form.description.length}/5,000 characters</small>
                {fieldErrors.description ? <small id="product-description-error" className="product-field-error">{fieldErrors.description}</small> : null}
              </label>
              <label className="dashboard-field">
                <span>Category <em>Required</em></span>
                <select
                  value={form.category}
                  onChange={(event) => patchForm({
                    category: event.target.value,
                    subcategory: "",
                    isCustomSubcategory: false,
                  })}
                  disabled={busy}
                  required
                  data-product-field="category"
                  aria-invalid={Boolean(fieldErrors.category)}
                  aria-describedby={fieldErrors.category ? "product-category-error" : undefined}
                >
                  <option value="">Select a category</option>
                  {form.category && !PRODUCT_CATEGORIES.includes(form.category)
                    ? <option value={form.category}>{form.category}</option>
                    : null}
                  {PRODUCT_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
                </select>
                {fieldErrors.category ? <small id="product-category-error" className="product-field-error">{fieldErrors.category}</small> : null}
              </label>
              <label className="dashboard-field">
                <span>Subcategory <em>Required</em></span>
                <select
                  value={form.isCustomSubcategory || (
                    form.subcategory !== "" && !subcategoriesForForm.includes(form.subcategory)
                  ) ? CUSTOM_SUBCATEGORY : form.subcategory}
                  onChange={(event) => {
                    if (event.target.value === CUSTOM_SUBCATEGORY) {
                      patchForm({ isCustomSubcategory: true, subcategory: "" });
                    } else {
                      patchForm({ isCustomSubcategory: false, subcategory: event.target.value });
                    }
                  }}
                  disabled={busy || !form.category}
                  required={!form.isCustomSubcategory}
                  data-product-field="subcategory"
                  aria-invalid={Boolean(fieldErrors.subcategory)}
                  aria-describedby={fieldErrors.subcategory ? "product-subcategory-error" : undefined}
                >
                  <option value="">Select a subcategory</option>
                  {subcategoriesForForm.map((subcategory) => (
                    <option key={subcategory} value={subcategory}>{subcategory}</option>
                  ))}
                  <option value={CUSTOM_SUBCATEGORY}>Add a custom subcategory…</option>
                </select>
                {form.isCustomSubcategory || (
                  form.subcategory !== "" && !subcategoriesForForm.includes(form.subcategory)
                ) ? (
                  <input
                    maxLength={80}
                    value={form.subcategory}
                    onChange={(event) => patchForm({ subcategory: event.target.value, isCustomSubcategory: true })}
                    placeholder="Enter a subcategory"
                    disabled={busy}
                    data-product-field="subcategory"
                    aria-invalid={Boolean(fieldErrors.subcategory)}
                    aria-describedby={fieldErrors.subcategory ? "product-subcategory-error" : undefined}
                  />
                ) : null}
                {fieldErrors.subcategory ? <small id="product-subcategory-error" className="product-field-error">{fieldErrors.subcategory}</small> : null}
              </label>
            </div>
          </section>

          <section className="product-form-section" aria-labelledby="product-media-title">
            <div className="product-form-section-heading">
              <span className="product-form-step">03</span>
              <div><h3 id="product-media-title">Product media</h3><p>Show buyers your product with square images and an optional video.</p></div>
            </div>
            <div className="product-media-management">
              <div className="product-media-editor-heading">
                <div><strong>Product images</strong><small>Square images · {form.images.length}/4</small></div>
              </div>
              <div className="product-media-upload-grid">
                {Array.from({ length: 4 }, (_, slot) => {
                  const image = form.images[slot];
                  return (
                    <div className="product-media-upload-slot" key={slot}>
                      <span className="product-media-slot-label">Image {slot + 1}</span>
                      <ImageCropUploader
                        kind="product"
                        storefrontId={storefrontId}
                        imageUrl={image?.url ?? null}
                        disabled={busy || mediaUploadBusy}
                        onBusyChange={setMediaUploadBusy}
                        onUploaded={(path, url) => updateProductImage(slot, path, url)}
                        onRemove={() => removeProductImage(slot)}
                        onError={(message) => setFormError(message)}
                      />
                      {image ? (
                        <div className="product-media-reorder">
                          <button
                            type="button"
                            onClick={() => moveProductImage(slot, -1)}
                            disabled={busy || slot === 0}
                            aria-label={`Move image ${slot + 1} earlier`}
                          ><ArrowUp size={15} aria-hidden="true" /> Move earlier</button>
                          <button
                            type="button"
                            onClick={() => moveProductImage(slot, 1)}
                            disabled={busy || slot === form.images.length - 1}
                            aria-label={`Move image ${slot + 1} later`}
                          ><ArrowDown size={15} aria-hidden="true" /> Move later</button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              <div className="product-video-editor">
                <label className="dashboard-field" htmlFor="product-video-url">
                  <span><Video size={16} aria-hidden="true" /> Product video <em>Optional</em></span>
                  <input
                    id="product-video-url"
                    type="url"
                    inputMode="url"
                    autoComplete="url"
                    placeholder="Paste a YouTube or Instagram video URL"
                    value={form.videoUrl}
                    onChange={(event) => patchForm({ videoUrl: event.target.value })}
                    disabled={busy}
                    aria-invalid={Boolean(videoPreview && !videoPreview.ok)}
                    aria-describedby="product-video-help"
                  />
                  <small id="product-video-help">Add one YouTube video or public Instagram Reel/post. Video stays on its platform; do not upload a video file.</small>
                </label>
                {videoPreview && !videoPreview.ok ? (
                  <p className="product-video-validation" role="alert">{videoPreview.message}</p>
                ) : null}
                {videoPreview?.ok ? (
                  <div className="product-video-preview">
                    {videoPreview.value.provider === "youtube" ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={`https://img.youtube.com/vi/${videoPreview.value.videoId}/hqdefault.jpg`}
                        alt="YouTube video thumbnail"
                        loading="lazy"
                      />
                    ) : (
                      <span className="product-video-instagram-preview">Instagram video</span>
                    )}
                    <div>
                      <strong>{videoPreview.value.provider === "youtube" ? "YouTube detected" : "Instagram detected"}</strong>
                      <a href={videoPreview.value.originalUrl} target="_blank" rel="noreferrer">Preview video on {videoPreview.value.provider === "youtube" ? "YouTube" : "Instagram"}</a>
                    </div>
                    <button
                      type="button"
                      className="dashboard-small-button"
                      onClick={() => patchForm({ videoUrl: "" })}
                      disabled={busy}
                    >Remove video</button>
                  </div>
                ) : null}
                {videoPreview === null && form.videoUrl.trim() ? (
                  <button type="button" className="dashboard-small-button" onClick={() => patchForm({ videoUrl: "" })} disabled={busy}>
                    Remove video URL
                  </button>
                ) : null}
              </div>
            </div>
          </section>

          <section className="product-form-section" aria-labelledby="product-type-title">
            <div className="product-form-section-heading">
              <span className="product-form-step">04</span>
              <div><h3 id="product-type-title">Product type</h3><p>Choose the format you want to offer.</p></div>
            </div>
            <div className="product-choice-grid product-type-grid" role="group" aria-label="Product type">
              {productTypes.map(({ id, name, description, icon: Icon, available }) => (
                <button
                  type="button"
                  key={id}
                  className={`product-choice-tile${form.productType === id ? " selected" : ""}${!available ? " unavailable" : ""}`}
                  aria-pressed={form.productType === id}
                  onClick={() => patchForm({ productType: id })}
                  disabled={busy}
                >
                  <span className="product-choice-icon"><Icon size={20} aria-hidden="true" /></span>
                  <strong>{name}</strong>
                  <small>{description}</small>
                  {!available ? <span className="product-coming-soon">Coming soon</span> : null}
                  {form.productType === id ? <Check className="product-choice-check" size={17} aria-hidden="true" /> : null}
                </button>
              ))}
            </div>
            {form.productType !== "digital" ? (
              <p className="product-type-notice" role="status">
                Course, subscription, and booking delivery are not supported yet. You can explore these product types, but only Digital Product listings can be saved today.
              </p>
            ) : null}
          </section>

          <section className="product-form-section" aria-labelledby="product-pricing-title">
            <div className="product-form-section-heading">
              <span className="product-form-step">05</span>
              <div><h3 id="product-pricing-title">Pricing</h3><p>Choose how customers will access your product.</p></div>
            </div>
            <div className="product-choice-grid product-pricing-grid" role="group" aria-label="Product pricing">
              <button type="button" className={`product-choice-tile${!form.isFree ? " selected" : ""}`} aria-pressed={!form.isFree} onClick={() => patchForm({ isFree: false })} disabled={busy}>
                <span className="product-choice-icon"><CreditCard size={20} aria-hidden="true" /></span>
                <strong>Paid Product</strong>
                <small>Sell your product at a fixed price.</small>
                {!form.isFree ? <Check className="product-choice-check" size={17} aria-hidden="true" /> : null}
              </button>
              <button type="button" className={`product-choice-tile${form.isFree ? " selected" : ""}`} aria-pressed={form.isFree} onClick={() => patchForm({ isFree: true })} disabled={busy}>
                <span className="product-choice-icon"><Download size={20} aria-hidden="true" /></span>
                <strong>Lead Magnet</strong>
                <small>Offer it at no cost to attract and engage your audience.</small>
                {form.isFree ? <Check className="product-choice-check" size={17} aria-hidden="true" /> : null}
              </button>
            </div>
            {!form.isFree ? (
              <div className="product-price-pair">
                <label className="dashboard-field product-price-field">
                  <span>Original price (INR) <em>Optional</em></span>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    inputMode="decimal"
                    placeholder="e.g. 999"
                    value={form.compareAtPrice}
                    onChange={(event) => patchForm({ compareAtPrice: event.target.value })}
                    disabled={busy}
                    data-product-field="compareAtPrice"
                    aria-invalid={Boolean(fieldErrors.compareAtPrice)}
                    aria-describedby={fieldErrors.compareAtPrice ? "product-compare-price-error" : "product-compare-price-hint"}
                  />
                  {fieldErrors.compareAtPrice ? (
                    <small id="product-compare-price-error" className="product-field-error">{fieldErrors.compareAtPrice}</small>
                  ) : (
                    <small id="product-compare-price-hint">The regular price, shown struck through. Leave empty for no discount.</small>
                  )}
                </label>
                <label className="dashboard-field product-price-field">
                  <span>Selling price (INR) <em>Required</em></span>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    inputMode="decimal"
                    placeholder="e.g. 549"
                    value={form.price}
                    onChange={(event) => patchForm({ price: event.target.value })}
                    disabled={busy}
                    data-product-field="price"
                    aria-invalid={Boolean(fieldErrors.price)}
                    aria-describedby={fieldErrors.price ? "product-price-error" : "product-price-hint"}
                  />
                  {fieldErrors.price ? (
                    <small id="product-price-error" className="product-field-error">{fieldErrors.price}</small>
                  ) : (
                    <small id="product-price-hint">What buyers pay at checkout.</small>
                  )}
                </label>
                <PricingPreview price={form.price} compareAtPrice={form.compareAtPrice} disabled={busy} onRemoveDiscount={() => patchForm({ compareAtPrice: "" })} />
              </div>
            ) : (
              <p className="product-manager-note">Lead Magnets are free, so they have no price or discount. They are delivered through customer email claims.</p>
            )}
          </section>

          <section className="product-form-section product-visibility-section" aria-labelledby="product-visibility-title">
            <div className="product-form-section-heading">
              <span className="product-form-step">06</span>
              <div><h3 id="product-visibility-title">Visibility</h3><p>Choose whether this listing is shown on your storefront.</p></div>
            </div>
            <label className="dashboard-field product-visibility-field">
              <span>Listing status</span>
              <select value={form.isActive ? "active" : "inactive"} onChange={(event) => patchForm({ isActive: event.target.value === "active" })} disabled={busy}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </label>
          </section>

          <div className="product-editor-footer">
            {formError ? (
              <div className="product-form-error" ref={formErrorRef} role="alert" aria-live="assertive">
                <AlertCircle size={19} aria-hidden="true" />
                <div><strong>Unable to save product</strong><p>{formError}</p></div>
                {formError.includes("listing limit") || formError.includes("listing lifetime") ? <Link href="/dashboard#creator-upgrade">Upgrade plan</Link> : null}
              </div>
            ) : null}
            <div className="product-editor-footer-actions">
              <button className="dashboard-small-button" type="button" onClick={closeForm} disabled={busy || mediaUploadBusy}>Cancel</button>
              <AsyncActionButton
                className="dashboard-small-button product-save-button"
                type="submit"
                disabled={mediaUploadBusy || form.productType !== "digital"}
                pending={busyAction === "save"}
                pendingLabel="Saving product..."
              >
                Save Product
              </AsyncActionButton>
            </div>
          </div>
        </form>
      ) : null}

      {products.length ? (
        <>
          <div className="product-list-filters" aria-label="Filter products">
            <label className="dashboard-field">
              <span>Search products</span>
              <input value={productSearch} onChange={(event) => setProductSearch(event.target.value)} placeholder="Search name or description" />
            </label>
            <label className="dashboard-field">
              <span>Category</span>
              <select
                value={categoryFilter}
                onChange={(event) => {
                  setCategoryFilter(event.target.value);
                  setSubcategoryFilter("all");
                }}
              >
                <option value="all">All categories</option>
                {filterCategories.map((category) => <option key={category} value={category}>{category}</option>)}
              </select>
            </label>
            <label className="dashboard-field">
              <span>Subcategory</span>
              <select value={subcategoryFilter} onChange={(event) => setSubcategoryFilter(event.target.value)}>
                <option value="all">All subcategories</option>
                {subcategoriesForFilter.map((subcategory) => (
                  <option key={subcategory} value={subcategory}>{subcategory}</option>
                ))}
              </select>
            </label>
          </div>
          <p className="product-manager-note">
            Feature up to 2 products to show them first in “More from this Creator” on product pages.
            {" "}{featuredProductCount}/2 currently featured.
          </p>
          {filteredProducts.length ? (
            <section className="product-list" aria-label="Your products">
              {filteredProducts.map((product) => (
            <article className="product-list-card" key={product.id}>
              <div className="product-list-cover-wrap">
                <div className="product-list-cover">
                {product.coverImageUrl ? (
                  <Image src={product.coverImageUrl} alt="" width={300} height={300} unoptimized />
                ) : (
                    <div className="product-list-placeholder" aria-hidden="true"><FileImage size={34} strokeWidth={1.5} /></div>
                )}
                </div>
                <span className={product.isActive && product.fileName ? "product-status active product-image-status" : "product-status product-image-status"}>
                  {!product.fileName ? "Draft" : product.isActive ? "Active" : "Inactive"}
                </span>
              </div>
              <div className="product-list-copy">
                <div className="product-list-title-row">
                  <h2>{product.name}</h2>
                </div>
                <p>{product.description}</p>
                <div className="product-list-classification">
                  <span>{product.isFree ? "Lead Magnet" : "Paid Product"}</span>
                  {product.category ? <span>{product.category}</span> : null}
                  {product.subcategory ? <span>{product.subcategory}</span> : null}
                </div>
                <div className="product-list-details">
                  <strong>{product.isFree ? "No cost" : rupeePrice(product.pricePaise)}</strong>
                  <span className="product-file-details" title={product.fileName ?? "File required"}>
                    {product.fileName ?? "File required"}
                    {product.fileSize !== null ? ` · ${formatFileSize(product.fileSize)}` : ""}
                  </span>
                </div>
                <div className="product-list-actions">
                  <AsyncActionButton
                    type="button"
                    className="dashboard-small-button"
                    onClick={() => void toggleFeatured(product)}
                    disabled={
                      busy ||
                      storefrontStatus === "deletion_pending" ||
                      (!product.isFeatured && featuredProductCount >= 2)
                    }
                    pending={busyAction === "feature"}
                    pendingLabel={product.isFeatured ? "Unfeaturing..." : "Featuring..."}
                    aria-pressed={product.isFeatured}
                  >
                    <Star
                      size={15}
                      aria-hidden="true"
                      fill={product.isFeatured ? "currentColor" : "none"}
                    />
                    <span>{product.isFeatured ? "Featured" : "Feature"}</span>
                  </AsyncActionButton>
                  <button type="button" className="dashboard-small-button" onClick={() => startEdit(product)} disabled={busy}>
                    <Edit3 size={15} aria-hidden="true" /><span>Edit</span>
                  </button>
                  <button type="button" className="dashboard-small-button" onClick={() => setPreview(product)}>
                    <Eye size={15} aria-hidden="true" /><span>Preview</span>
                  </button>
                  <AsyncActionButton
                    type="button"
                    className="dashboard-small-button"
                    onClick={() => void toggleActive(product)}
                    disabled={busy || !product.fileName || storefrontStatus === "deletion_pending"}
                    pending={busyAction === "toggle"}
                    pendingLabel={product.isActive ? "Deactivating..." : "Activating..."}
                  >
                    <Power size={15} aria-hidden="true" /><span>{product.isActive ? "Deactivate" : "Activate"}</span>
                  </AsyncActionButton>
                  <AsyncActionButton
                    type="button"
                    className="dashboard-danger-button"
                    onClick={() => void deleteProduct(product)}
                    disabled={busy || storefrontStatus === "deletion_pending"}
                    pending={busyAction === "delete"}
                    pendingLabel="Deleting product..."
                  >
                    <Trash2 size={15} aria-hidden="true" /><span>Delete</span>
                  </AsyncActionButton>
                </div>
              </div>
            </article>
              ))}
            </section>
          ) : (
            <p className="product-manager-note">No products match these filters.</p>
          )}
        </>
      ) : storefrontId ? (
        <div className="product-manager-empty">
          <h2>No products yet</h2>
          <p>Add your first digital product to show it in the storefront catalogue.</p>
          <button className="dashboard-small-button" type="button" onClick={startCreate} disabled={storefrontStatus === "deletion_pending"}>
            <Plus size={16} aria-hidden="true" /> Add product
          </button>
        </div>
      ) : null}

      {preview ? (
        <div className="product-preview-backdrop" role="presentation" onClick={() => setPreview(null)}>
          <section
            className="product-preview-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="product-preview-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="product-editor-heading">
              <div>
                <span className="dashboard-eyebrow">Product preview</span>
                <h2 id="product-preview-title">{preview.name}</h2>
              </div>
              <button type="button" className="dashboard-icon-button" onClick={() => setPreview(null)} aria-label="Close preview">
                <X size={17} aria-hidden="true" />
              </button>
            </div>
            <div className="product-preview-card">
              <StorefrontProductCard product={preview} />
            </div>
          </section>
        </div>
      ) : null}

    </div>
  );
}
