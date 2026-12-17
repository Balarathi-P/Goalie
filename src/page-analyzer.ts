export interface PageSnapshot {
  url: string;
  domain: string;
  title: string;
  description: string;
  headings: string[];
  text: string;
  language: string;
}

const MAX_TEXT_LENGTH = 8_000;
const INITIAL_CONTENT_THRESHOLD = 400;
const ASYNC_CONTENT_THRESHOLD = 100;
const CONTENT_SETTLE_DELAY_MS = 150;
const MAX_CONTENT_WAIT_MS = 1_000;
const BLOCK_TEXT_SELECTOR = [
  "address",
  "article",
  "blockquote",
  "dd",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "h1",
  "h2",
  "h3",
  "li",
  "main",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "ul",
].join(",");

const EXCLUDED_CONTENT_SELECTOR = [
  "script",
  "style",
  "noscript",
  "nav",
  "header",
  "footer",
  "aside",
  "form",
  "button",
  "input",
  "select",
  "textarea",
  "iframe",
  "svg",
  "canvas",
  "dialog",
  "menu",
  "template",
  "[hidden]",
  "[aria-hidden='true']",
  "[inert]",
  "[role='banner']",
  "[role='navigation']",
  "[role='contentinfo']",
  "[role='search']",
  "[role='tablist']",
  "[role='tab']",
  "[role='toolbar']",
  "[role='menu']",
].join(",");

function normalizeWhitespace(value: string | null | undefined): string {
  return value?.replace(/\s+/g, " ").trim() ?? "";
}

function getMetaContent(doc: Document, selector: string): string {
  return normalizeWhitespace(doc.querySelector<HTMLMetaElement>(selector)?.content);
}

function getReadableText(root: Element): string {
  const showText = root.ownerDocument.defaultView?.NodeFilter.SHOW_TEXT ?? 4;
  const walker = root.ownerDocument.createTreeWalker(root, showText);
  const parts: string[] = [];
  let previousBlock: Element | null = null;
  let currentNode: Node | null;

  while ((currentNode = walker.nextNode())) {
    const parent = currentNode.parentElement;
    const currentBlock = parent?.closest(BLOCK_TEXT_SELECTOR) ?? null;
    if (parts.length > 0 && currentBlock !== previousBlock) {
      parts.push(" ");
    }

    parts.push(currentNode.textContent ?? "");
    previousBlock = currentBlock;
  }

  return normalizeWhitespace(parts.join(""));
}

function getCandidateText(candidate: Element): string {
  const content = candidate.cloneNode(true) as Element;
  content.querySelectorAll(EXCLUDED_CONTENT_SELECTOR).forEach((element) => element.remove());

  const text = getReadableText(content);
  if (!text) {
    return "";
  }

  const linkTextLength = Array.from(content.querySelectorAll("a, [role='link']"))
    .reduce((length, link) => length + normalizeWhitespace(link.textContent).length, 0);
  const hasReadableBlocks = content.querySelector("p, blockquote, pre, dl, dd, dt");
  const isSemanticContent = candidate.matches(
    "article, [itemprop='articleBody'], main, [role='main']",
  );
  const minimumLength = isSemanticContent ? 30 : 80;

  if (
    linkTextLength >= text.length * 0.65 ||
    (!hasReadableBlocks && text.length < minimumLength)
  ) {
    return "";
  }

  return text.slice(0, MAX_TEXT_LENGTH);
}

function getPageText(doc: Document): string {
  const candidates: Element[] = [];
  const seen = new Set<Element>();
  const addCandidate = (candidate: Element | null): void => {
    if (candidate && !seen.has(candidate)) {
      seen.add(candidate);
      candidates.push(candidate);
    }
  };

  for (const heading of Array.from(doc.querySelectorAll("h1, h2, h3"))) {
    if (heading.closest(EXCLUDED_CONTENT_SELECTOR)) {
      continue;
    }

    let ancestor = heading.parentElement;
    for (let depth = 0; ancestor && ancestor !== doc.body && depth < 8; depth += 1) {
      addCandidate(ancestor);
      ancestor = ancestor.parentElement;
    }
  }

  doc
    .querySelectorAll("[itemprop='articleBody'], article, main, [role='main']")
    .forEach((candidate) => addCandidate(candidate));
  addCandidate(doc.body);

  for (const candidate of candidates) {
    const text = getCandidateText(candidate);
    if (text) {
      return text;
    }
  }

  return "";
}

function getDomain(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

export function analyzePage(doc: Document): PageSnapshot {
  const url = doc.location?.href || doc.URL || "";
  const description =
    getMetaContent(doc, 'meta[name="description" i]') ||
    getMetaContent(doc, 'meta[property="og:description" i]');
  const headings = Array.from(doc.querySelectorAll("h1, h2, h3"))
    .filter((heading) => !heading.closest(EXCLUDED_CONTENT_SELECTOR))
    .map((heading) => normalizeWhitespace(heading.textContent))
    .filter(Boolean);

  return {
    url,
    domain: getDomain(url),
    title: normalizeWhitespace(doc.title),
    description,
    headings,
    text: getPageText(doc),
    language: normalizeWhitespace(
      doc.documentElement?.lang || doc.documentElement?.getAttribute("xml:lang"),
    ),
  };
}

function isExcludedMutationNode(node: Node): boolean {
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
  return Boolean(element?.closest(EXCLUDED_CONTENT_SELECTOR));
}

function containsPageHeading(node: Node): boolean {
  if (node.nodeType !== 1) {
    return false;
  }

  const element = node as Element;
  const headings = [
    ...(element.matches("h1, h2, h3") ? [element] : []),
    ...Array.from(element.querySelectorAll("h1, h2, h3")),
  ];

  return headings.some((heading) => !heading.closest(EXCLUDED_CONTENT_SELECTOR));
}

export function analyzePageWhenReady(doc: Document): Promise<PageSnapshot> {
  const initialSnapshot = analyzePage(doc);
  if (
    initialSnapshot.headings.length > 0 ||
    initialSnapshot.text.length >= INITIAL_CONTENT_THRESHOLD
  ) {
    return Promise.resolve(initialSnapshot);
  }

  const view = doc.defaultView;
  const root = doc.body || doc.documentElement;
  if (!view || !root) {
    return Promise.resolve(initialSnapshot);
  }

  return new Promise((resolve, reject) => {
    let completed = false;
    let changedTextLength = 0;
    let quietTimer: number | undefined;
    let timeoutTimer: number;
    const observer = new view.MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === "characterData" && !isExcludedMutationNode(mutation.target)) {
          changedTextLength += mutation.target.textContent?.length ?? 0;
          continue;
        }

        for (const node of Array.from(mutation.addedNodes)) {
          if (isExcludedMutationNode(node)) {
            continue;
          }

          changedTextLength += node.textContent?.length ?? 0;
          if (containsPageHeading(node)) {
            changedTextLength = ASYNC_CONTENT_THRESHOLD;
          }
        }
      }

      if (changedTextLength < ASYNC_CONTENT_THRESHOLD) {
        return;
      }

      if (quietTimer !== undefined) {
        view.clearTimeout(quietTimer);
      }
      quietTimer = view.setTimeout(() => finish(true), CONTENT_SETTLE_DELAY_MS);
    });

    const finish = (reanalyze: boolean): void => {
      if (completed) {
        return;
      }

      completed = true;
      observer.disconnect();
      view.clearTimeout(timeoutTimer);
      if (quietTimer !== undefined) {
        view.clearTimeout(quietTimer);
      }

      try {
        resolve(reanalyze ? analyzePage(doc) : initialSnapshot);
      } catch (error) {
        reject(error);
      }
    };

    observer.observe(root, { childList: true, characterData: true, subtree: true });
    timeoutTimer = view.setTimeout(
      () => finish(changedTextLength > 0),
      MAX_CONTENT_WAIT_MS,
    );
  });
}
