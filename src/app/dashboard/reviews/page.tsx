import { redirect } from "next/navigation";

// Reviews is no longer a creator dashboard section. Review data, buyer review pages and admin
// moderation are unchanged; the product page still shows published reviews.
export default function CreatorReviewsPage() {
  redirect("/dashboard");
}
