import Image from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Breadcrumbs } from "@/components/site-header";
import { ResourceViewEvent } from "@/components/resource-view-event";
import { TrackLink } from "@/components/track-link";
import type { ResourceArticle, ResourceGuideContent, ResourceGuideScreenshot, ResourceGuideStep } from "@/lib/resources";
import { canonical, PRODUCTION_URL } from "@/lib/site";

const SETUP_VIDEO_ID = "";
const BUYER_VIDEO_ID = "zwK4Tv35nfw";

function getStepId(title: string) {
  const slug = title
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return /^\d/.test(slug) ? `step-${slug}` : slug;
}

function GuideText({ text }: { text: string }) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return <code key={index}>{part.slice(1, -1)}</code>;
    }
    return part;
  });
}

function GuideScreenshot({
  screenshot,
  priority,
}: {
  screenshot: ResourceGuideScreenshot;
  priority: boolean;
}) {
  return (
    <figure className="article-chart resource-guide-screenshot">
      <a
        href={screenshot.src}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Open full-size screenshot: ${screenshot.alt}`}
      >
        <Image
          src={screenshot.src}
          alt={screenshot.alt}
          width={screenshot.width}
          height={screenshot.height}
          sizes="(max-width: 760px) 100vw, 740px"
          fetchPriority={priority ? "high" : undefined}
          loading={priority ? "eager" : "lazy"}
        />
      </a>
      <figcaption>{screenshot.caption}</figcaption>
    </figure>
  );
}

function GuideStep({
  step,
  headingLevel,
  priority,
}: {
  step: ResourceGuideStep;
  headingLevel: "h2" | "h3";
  priority: boolean;
}) {
  const Heading = headingLevel;
  const id = getStepId(step.title);

  return (
    <section className="resource-guide-step" aria-labelledby={id}>
      <Heading id={id}>{step.title}</Heading>
      {step.paragraphs?.map((paragraph, index) => (
        <p key={index}><GuideText text={paragraph} /></p>
      ))}
      {step.orderedItems ? (
        <ol>
          {step.orderedItems.map((item, index) => (
            <li key={index}><GuideText text={item} /></li>
          ))}
        </ol>
      ) : null}
      {step.bulletItems ? (
        <ul>
          {step.bulletItems.map((item, index) => (
            <li key={index}><GuideText text={item} /></li>
          ))}
        </ul>
      ) : null}
      {step.screenshots.map((screenshot, index) => (
        <GuideScreenshot
          key={screenshot.src}
          screenshot={screenshot}
          priority={priority && index === 0}
        />
      ))}
    </section>
  );
}

export function ResourceGuidePage({
  article,
  guide,
}: {
  article: ResourceArticle;
  guide: ResourceGuideContent;
}) {
  const steps = guide.steps ?? guide.stages?.flatMap((stage) => stage.steps) ?? [];
  const videoId = article.slug === "how-to-set-up-your-store-on-cloverloop"
    ? SETUP_VIDEO_ID
    : article.slug === "how-buyers-buy-from-your-cloverloop-store"
      ? BUYER_VIDEO_ID
      : "";
  const articleUrl = canonical(`/resources/${article.slug}`);
  const articleSchema = {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: article.title,
    description: article.description,
    image: `${PRODUCTION_URL}${article.image}`,
    publisher: {
      "@type": "Organization",
      name: "CloverLoop",
      url: PRODUCTION_URL,
    },
    mainEntityOfPage: articleUrl,
  };
  const breadcrumbSchema = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: PRODUCTION_URL },
      { "@type": "ListItem", position: 2, name: "Resources", item: canonical("/resources") },
      { "@type": "ListItem", position: 3, name: article.title, item: articleUrl },
    ],
  };

  return (
    <>
      <ResourceViewEvent slug={article.slug} />
      <Breadcrumbs items={[
        { label: "Home", href: "/" },
        { label: "Resources", href: "/resources" },
        { label: article.title },
      ]} />
      <article className="article-page resource-guide-page">
        <header className="article-header reading-width">
          <h1>{article.title}</h1>
          <p className="article-intro">{guide.intro}</p>
        </header>
        <nav className="article-toc reading-width" aria-label="On this page">
          <h2>On this page</h2>
          <ol>
            {steps.map((step) => (
              <li key={step.title}><a href={`#${getStepId(step.title)}`}>{step.title}</a></li>
            ))}
          </ol>
        </nav>
        {videoId ? (
          <div className="resource-guide-video reading-width">
            <iframe
              src={`https://www.youtube-nocookie.com/embed/${videoId}`}
              title={`${article.title} video`}
              loading="lazy"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          </div>
        ) : null}
        <div className="reading-width article-copy">
          {guide.steps ? guide.steps.map((step, index) => (
            <GuideStep
              key={step.title}
              step={step}
              headingLevel="h2"
              priority={index === 0}
            />
          )) : guide.stages?.map((stage, stageIndex) => (
            <section className="resource-guide-stage" key={stage.title}>
              <h2>{stage.title}</h2>
              {stage.steps.map((step, stepIndex) => (
                <GuideStep
                  key={step.title}
                  step={step}
                  headingLevel="h3"
                  priority={stageIndex === 0 && stepIndex === 0}
                />
              ))}
            </section>
          ))}
          <aside className="article-callout resource-guide-good-to-know">
            <h2>Good to know</h2>
            <ul>
              {guide.goodToKnow.map((fact) => (
                <li key={fact}><GuideText text={fact} /></li>
              ))}
            </ul>
          </aside>
          <div className="resource-guide-cta">
            <TrackLink
              href="/signup"
              event="resource_cta_click"
              eventValue={article.slug}
              className="button"
            >
              Start free <ArrowRight size={16} />
            </TrackLink>
          </div>
          <p className="resource-guide-next">
            <Link href={guide.nextGuide.href}>{guide.nextGuide.label} <ArrowRight size={16} /></Link>
          </p>
        </div>
      </article>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(articleSchema) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbSchema) }} />
    </>
  );
}
