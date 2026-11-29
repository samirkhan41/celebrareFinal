const NAMED_HTML_ENTITIES = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  "#39": "'",
  inr: "₹",
  rupee: "₹",
};

export const decodeHtmlEntities = (input = "") =>
  String(input).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z0-9]+);/g, (match, entity) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return NAMED_HTML_ENTITIES[entity.toLowerCase()] ?? match;
  });

export const htmlToText = (html = "") => {
  if (!html) return "";
  const withoutHidden = String(html)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, " ");

  const withBreaks = withoutHidden.replace(
    /<\/?(?:br|p|div|tr|td|th|li|h[1-6])\b[^>]*>/gi,
    "\n"
  );
  const stripped = withBreaks.replace(/<[^>]+>/g, " ");

  return decodeHtmlEntities(stripped)
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
};

const CURRENCY_PATTERN = "(?:₹|rs\\.?|inr)";
const AMOUNT_VALUE_PATTERN = "([\\d,]+(?:\\.\\d{1,2})?)";

const DEBIT_PATTERN =
  /\b(?:debited|debit\s+alert|you(?:'ve|\s+have)?\s+(?:paid|sent|spent|withdrawn|transferred)|paid\s+to|sent\s+(?:₹|rs\.?|inr)|withdrawn\s+from)\b/i;

const CREDIT_PATTERNS = [
  new RegExp(
    `\\byou(?:'ve|\\s+have)?\\s+received\\s+${CURRENCY_PATTERN}\\s*${AMOUNT_VALUE_PATTERN}`,
    "i"
  ),
  new RegExp(
    `\\breceived\\s+${CURRENCY_PATTERN}\\s*${AMOUNT_VALUE_PATTERN}\\s+(?:via\\s+upi\\s+)?in\\s+your\\s+(?:slice\\s+)?(?:bank\\s+)?account\\b`,
    "i"
  ),
  /\bcredited\b/i,
];

const BALANCE_LINE_PATTERN =
  /\b(?:avl\.?\s*bal\.?|available\s+bal(?:ance)?|closing\s+bal(?:ance)?|current\s+bal(?:ance)?)\s*[:.\-]?\s*(?:₹|rs\.?|inr)?\s*[\d,]+(?:\.\d{1,2})?/gi;

const extractCreditAmount = (text) => {
  const withoutBalances = text.replace(BALANCE_LINE_PATTERN, " ");

  const afterCreditVerb = withoutBalances.match(
    new RegExp(
      `(?:you(?:'ve|\\s+have)?\\s+received|received|credited(?:\\s+(?:with|by|for|of))?)\\s*${CURRENCY_PATTERN}\\s*${AMOUNT_VALUE_PATTERN}`,
      "i"
    )
  );
  if (afterCreditVerb) {
    const val = parseFloat(afterCreditVerb[1].replace(/,/g, ""));
    return Number.isFinite(val) && val > 0 ? val : null;
  }

  const beforeCredited = withoutBalances.match(
    new RegExp(
      `${CURRENCY_PATTERN}\\s*${AMOUNT_VALUE_PATTERN}\\s+(?:has\\s+been\\s+|is\\s+)?credited\\b`,
      "i"
    )
  );
  if (beforeCredited) {
    const val = parseFloat(beforeCredited[1].replace(/,/g, ""));
    return Number.isFinite(val) && val > 0 ? val : null;
  }

  return null;
};

const extractRrnOrUtr = (text) => {
  const match = text.match(
    /(?:\bRRN(?:\s*(?:No\.?|Number))?\b|\bUTR(?:\s*(?:No\.?|Number))?\b|\bUPI\s*Ref(?:erence)?(?:\s*(?:No\.?|Number|ID))?\b|\bRef(?:erence)?\s*(?:No\.?|Number)\b|\bTransaction\s*(?:ID|Ref(?:erence)?(?:\s*(?:No\.?|Number))?)\b)\s*[:.\-\s#]*\s*(?=[A-Za-z0-9]*\d)([A-Za-z0-9]{8,30})\b/i
  );
  return match ? match[1] : null;
};

const extractAccountLast4 = (text) => {
  const maskedMatch = text.match(
    /(?:\b(?:account|a\/c|ac)\b[^.\n]{0,20}?)?[xX*]{2,}[\s\-]?\d*(\d{4})\b/
  );
  if (maskedMatch) return maskedMatch[1];

  const endingMatch = text.match(
    /\b(?:account|a\/c|ac)\b[^.\n]{0,20}?\bending\s+(?:with|in)?\s*(\d{4})\b/i
  );
  return endingMatch ? endingMatch[1] : null;
};

export const parseBankEmail = (input) => {
  const rawText =
    typeof input === "string"
      ? decodeHtmlEntities(input)
      : input?.text
      ? decodeHtmlEntities(input.text)
      : htmlToText(input?.html || "");

  const normalized = rawText.replace(/[ \t\u00a0]+/g, " ").trim();

  const hasDebit = DEBIT_PATTERN.test(normalized);
  const hasCredit = CREDIT_PATTERNS.some((re) => re.test(normalized));
  const isCredit = hasCredit && !hasDebit;

  const amount = isCredit ? extractCreditAmount(normalized) : null;
  const utr = extractRrnOrUtr(normalized);
  const accountLast4 = extractAccountLast4(normalized);

  return {
    isCredit,
    amount,
    utr,
    rrn: utr,
    accountLast4,
  };
};

export const extractAndParseBankEmail = (mail) => {
  const textBody = mail?.text ? decodeHtmlEntities(mail.text).trim() : "";
  const htmlBody = mail?.html ? htmlToText(mail.html) : "";

  if (textBody) {
    const parsedText = parseBankEmail(textBody);
    if (parsedText.isCredit && parsedText.amount && parsedText.utr) {
      return parsedText;
    }
    if (htmlBody) {
      const parsedHtml = parseBankEmail(htmlBody);
      if (parsedHtml.isCredit && parsedHtml.amount && parsedHtml.utr) {
        return parsedHtml;
      }
    }
    return parsedText;
  }

  return parseBankEmail(htmlBody);
};
