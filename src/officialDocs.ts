import { getOfficialDocumentationTargets, JinjaExplanation } from "./explanations";

type DocsResponse = Pick<Response, "ok" | "text">;
type DocsFetcher = (url: string, init: RequestInit) => Promise<DocsResponse>;

interface OfficialDocsRecord {
   status: "loading" | "loaded" | "failed";
   descriptions?: Record<string, string>;
}

interface PersistentState {
   get<T>(key: string): T | undefined;
   update(key: string, value: unknown): PromiseLike<void>;
}

const stateKey = "jinjaTools.officialDocs";
const docsUrl = "https://jinja.palletsprojects.com/en/stable/templates/";
const requestTimeoutMs = 1200;

/**
 * Loads official descriptions synchronously from memory and fetches them at most once.
 *
 * The first fetch is initiated by the first Jinja document opened. Results and
 * attempt status are persisted so later documents and extension sessions never
 * trigger another request.
 */
export class OfficialDocumentationCache {
   private descriptions: Record<string, string> = {};
   private started: boolean;

   constructor(
      private readonly state: PersistentState,
      private readonly fetcher: DocsFetcher = (url, init) => fetch(url, init),
   ) {
      const saved = state.get<OfficialDocsRecord>(stateKey);
      this.started = saved?.status === "loaded" || saved?.status === "failed" || saved?.status === "loading";
      if (saved?.status === "loaded" && saved.descriptions) {
         this.descriptions = saved.descriptions;
      } else if (saved?.status === "loading") {
         void this.persist({ status: "failed" });
      }
   }

   /**
    * Returns an official description already in memory, without performing I/O.
    */
   getDescription(explanation: JinjaExplanation): string | undefined {
      return this.descriptions[getExplanationKey(explanation)];
   }

   /**
    * Starts the one-time documentation fetch in the background.
    */
   prefetch(): void {
      if (this.started) {
         return;
      }
      this.started = true;
      void this.fetchAndStore();
   }

   private async fetchAndStore(): Promise<void> {
      await this.persist({ status: "loading" });

      try {
         const controller = new AbortController();
         const timeout = setTimeout(() => controller.abort(), requestTimeoutMs);
         let html: string;
         try {
            const response = await this.fetcher(docsUrl, {
               signal: controller.signal,
               headers: {
                  Accept: "text/html",
               },
            });
            if (!response.ok) {
               throw new Error("Official Jinja documentation request failed.");
            }
            html = await response.text();
         } finally {
            clearTimeout(timeout);
         }

         const descriptions: Record<string, string> = {};
         for (const explanation of getOfficialDocumentationTargets()) {
            const description = extractOfficialDescription(html, explanation);
            if (description) {
               descriptions[getExplanationKey(explanation)] = description;
            }
         }

         this.descriptions = descriptions;
         await this.persist({ status: "loaded", descriptions });
      } catch {
         this.descriptions = {};
         await this.persist({ status: "failed" });
      }
   }

   private async persist(record: OfficialDocsRecord): Promise<void> {
      try {
         await this.state.update(stateKey, record);
      } catch {
         // Storage errors are also silent; the extension continues with bundled descriptions.
      }
   }
}

/**
 * Extracts a plain-text summary from a matching Jinja documentation entry.
 */
export function extractOfficialDescription(
   html: string,
   explanation: JinjaExplanation,
): string | undefined {
   let entry: string | undefined;

   if (explanation.kind === "filter" || explanation.kind === "test") {
      const namespace = explanation.kind === "filter" ? "jinja-filters" : "jinja-tests";
      const id = `${namespace}.${explanation.name}`;
      const escapedId = escapeRegExp(id);
      const definition = new RegExp(
         `<dt\\b[^>]*\\bid=["']${escapedId}["'][^>]*>[\\s\\S]*?<\\/dt>\\s*<dd\\b[^>]*>([\\s\\S]*?)<\\/dd>`,
         "i",
      ).exec(html);
      entry = definition?.[1];
   } else if (explanation.kind === "keyword") {
      const escapedName = escapeRegExp(explanation.name);
      const section = new RegExp(
         `<section\\b[^>]*\\bid=["']${escapedName}["'][^>]*>[\\s\\S]*?<h[2-6]\\b[^>]*>[\\s\\S]*?<\\/h[2-6]>\\s*<p\\b[^>]*>([\\s\\S]*?)<\\/p>`,
         "i",
      ).exec(html);
      entry = section?.[1];
   } else if (explanation.kind === "whitespace-control") {
      const section = /<section\b[^>]*\bid=["']whitespace-control["'][^>]*>([\s\S]*?)<\/section>/i.exec(html);
      if (section) {
         const paragraphs = [...section[1].matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
            .slice(0, 3)
            .map((match) => htmlToText(match[1]))
            .filter(Boolean);
         const summary = paragraphs.join(" ");
         return summary || undefined;
      }
   }

   if (!entry) {
      return undefined;
   }

   const firstParagraph = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(entry)?.[1];
   const text = htmlToText(firstParagraph ?? entry);
   return text.length > 0 ? text.slice(0, 600) : undefined;
}

function getExplanationKey(explanation: JinjaExplanation): string {
   return `${explanation.kind}:${explanation.name}`;
}

function escapeRegExp(value: string): string {
   return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function htmlToText(html: string): string {
   return decodeEntities(
      html
         .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
         .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
         .replace(/<br\b[^>]*>|<\/p>|<\/li>/gi, " ")
         .replace(/<[^>]*>/g, " ")
         .replace(/\s+/g, " ")
         .trim(),
   );
}

function decodeEntities(value: string): string {
   return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, code: string) => {
      if (code[0] === "#") {
         const numeric =
            code[1].toLowerCase() === "x"
               ? Number.parseInt(code.slice(2), 16)
               : Number.parseInt(code.slice(1), 10);
         return Number.isFinite(numeric) ? String.fromCodePoint(numeric) : entity;
      }

      const namedEntities: Record<string, string> = {
         amp: "&",
         apos: "'",
         gt: ">",
         lt: "<",
         nbsp: " ",
         quot: '"',
      };
      return namedEntities[code.toLowerCase()] ?? entity;
   });
}
