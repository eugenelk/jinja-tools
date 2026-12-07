/** The kinds of literal value whose type can be told from the template text alone. */
export type ValueType = "string" | "int" | "float" | "boolean" | "none" | "list" | "dict";

/** One parameter of a standard filter, after the value the filter is applied to. */
export interface FilterParameter {
   /** The keyword name, as in `truncate(length=10)`. */
   name: string;
   required?: boolean;
   /**
    * The literal types that make sense for this argument. A literal of another type is reported;
    * an argument that is not a literal (a variable, a call, an expression) is never reported.
    * Omitted when any value is fine.
    */
   types?: readonly ValueType[];
   /** The only strings that are valid, for an argument that selects a mode, such as `round`'s `method`. */
   values?: readonly string[];
}

/** The parameters of a standard filter. */
export interface FilterSignature {
   parameters: readonly FilterParameter[];
   /** True when arguments beyond the parameters are handed on to a test or another filter. */
   passthrough?: boolean;
}

/** A token of an argument, as the template parser produces them. A string token's value is its text without the quotes. */
export interface ArgumentToken {
   type: "name" | "string" | "number" | "op";
   value: string;
   start: number;
   end: number;
}

/** One argument of a filter call: positional (`10`), keyword (`length=10`) or starred (`*args`). */
export interface FilterArgument {
   /** The keyword, for a keyword argument. */
   name?: ArgumentToken;
   /** The tokens of the value, without the keyword and `=`. */
   value: readonly ArgumentToken[];
   star: boolean;
}

/** A problem found in the arguments of a filter call. */
export interface FilterIssue {
   start: number;
   end: number;
   message: string;
   severity: "error" | "warning";
   /** `jinja.filter-arguments` for the names and number of arguments, `jinja.filter-argument-type` for their values. */
   code: "jinja.filter-arguments" | "jinja.filter-argument-type";
}

const text: readonly ValueType[] = ["string"];
const integer: readonly ValueType[] = ["int"];
const optionalInteger: readonly ValueType[] = ["int", "none"];
const optionalText: readonly ValueType[] = ["string", "none"];
const flag: readonly ValueType[] = ["boolean"];
// An attribute is a name, or an index; none means the item itself.
const attribute: readonly ValueType[] = ["string", "int", "none"];

const optional = (name: string, types?: readonly ValueType[], values?: readonly string[]): FilterParameter => ({ name, types, values });
const required = (name: string, types?: readonly ValueType[]): FilterParameter => ({ name, types, required: true });
const none: FilterSignature = { parameters: [] };

/**
 * The parameters of the standard Jinja filters, in positional order (Jinja 3.1).
 *
 * Only what would make rendering fail, or what is certainly a mistake, is typed. Arguments
 * Jinja converts itself, such as the strings of `replace` or `join`, accept any value.
 * Filters that are not listed, such as `pprint` whose parameters differ between Jinja
 * versions, are not checked.
 */
export const filterSignatures: Readonly<Record<string, FilterSignature>> = {
   abs: none,
   attr: { parameters: [required("name", text)] },
   batch: { parameters: [required("linecount", integer), optional("fill_with")] },
   capitalize: none,
   center: { parameters: [optional("width", integer)] },
   count: none,
   d: { parameters: [optional("default_value"), optional("boolean", flag)] },
   default: { parameters: [optional("default_value"), optional("boolean", flag)] },
   dictsort: { parameters: [optional("case_sensitive", flag), optional("by", text, ["key", "value"]), optional("reverse", flag)] },
   e: none,
   escape: none,
   filesizeformat: { parameters: [optional("binary", flag)] },
   first: none,
   float: { parameters: [optional("default")] },
   forceescape: none,
   format: { parameters: [], passthrough: true },
   groupby: { parameters: [required("attribute", ["string", "int"]), optional("default"), optional("case_sensitive", flag)] },
   indent: { parameters: [optional("width", ["string", "int"]), optional("first", flag), optional("blank", flag)] },
   int: { parameters: [optional("default"), optional("base", integer)] },
   items: none,
   join: { parameters: [optional("d"), optional("attribute", attribute)] },
   last: none,
   length: none,
   list: none,
   lower: none,
   max: { parameters: [optional("case_sensitive", flag), optional("attribute", attribute)] },
   min: { parameters: [optional("case_sensitive", flag), optional("attribute", attribute)] },
   random: none,
   reject: { parameters: [optional("test", text)], passthrough: true },
   rejectattr: { parameters: [required("attribute", ["string", "int"]), optional("test", text)], passthrough: true },
   replace: { parameters: [required("old"), required("new"), optional("count", optionalInteger)] },
   reverse: none,
   round: { parameters: [optional("precision", integer), optional("method", text, ["common", "ceil", "floor"])] },
   safe: none,
   select: { parameters: [optional("test", text)], passthrough: true },
   selectattr: { parameters: [required("attribute", ["string", "int"]), optional("test", text)], passthrough: true },
   slice: { parameters: [required("slices", integer), optional("fill_with")] },
   sort: { parameters: [optional("reverse", flag), optional("case_sensitive", flag), optional("attribute", attribute)] },
   string: none,
   striptags: none,
   sum: { parameters: [optional("attribute", attribute), optional("start")] },
   title: none,
   tojson: { parameters: [optional("indent", ["int", "string", "none"])] },
   trim: { parameters: [optional("chars", optionalText)] },
   truncate: { parameters: [optional("length", integer), optional("killwords", flag), optional("end", text), optional("leeway", optionalInteger)] },
   unique: { parameters: [optional("case_sensitive", flag), optional("attribute", attribute)] },
   upper: none,
   urlencode: none,
   urlize: {
      parameters: [
         optional("trim_url_limit", optionalInteger),
         optional("nofollow", flag),
         optional("target", optionalText),
         optional("rel", optionalText),
         optional("extra_schemes", ["list", "none"]),
      ],
   },
   wordcount: none,
   wordwrap: {
      parameters: [optional("width", ["float"]), optional("break_long_words", flag), optional("wrapstring", optionalText), optional("break_on_hyphens", flag)],
   },
   xmlattr: { parameters: [optional("autospace", flag)] },
};

/**
 * Tells whether the arguments of a filter are checked, which is so for every standard Jinja filter
 * with a known signature.
 *
 * @param name Name of a filter.
 */
export function hasFilterSignature(name: string): boolean {
   return Object.hasOwn(filterSignatures, name);
}

/**
 * Returns the fewest and most arguments a standard filter accepts, positional and keyword together.
 *
 * @param name Name of a standard filter.
 * @returns The bounds, or undefined when the filter's parameters are not known.
 */
export function getFilterArity(name: string): [number, number] | undefined {
   if (!hasFilterSignature(name)) {
      return undefined;
   }
   const signature = filterSignatures[name];
   const min = signature.parameters.filter((parameter) => parameter.required).length;
   return [min, signature.passthrough ? Infinity : signature.parameters.length];
}

/**
 * Tells the type of a literal value from its tokens.
 *
 * Recognized: a string, a number (an integer, or a float when it has a fraction or an exponent),
 * a sign in front of a number, `true`, `false`, `none`, and a list `[...]` or dictionary `{...}`.
 * Anything else, such as a variable, a call or an expression, has no known type.
 *
 * @param tokens The tokens of one value.
 * @returns The type, or undefined when the value is not a literal.
 */
export function getLiteralType(tokens: readonly ArgumentToken[]): ValueType | undefined {
   const [first, second] = tokens;
   if (!first) {
      return undefined;
   }
   if (tokens.length === 1) {
      if (first.type === "string") {
         return "string";
      }
      if (first.type === "number") {
         return /[.eE]/.test(first.value) ? "float" : "int";
      }
      if (first.type === "name") {
         return /^(true|false)$/i.test(first.value) ? "boolean" : /^none$/i.test(first.value) ? "none" : undefined;
      }
      return undefined;
   }
   if (tokens.length === 2 && first.type === "op" && (first.value === "-" || first.value === "+") && second.type === "number") {
      return /[.eE]/.test(second.value) ? "float" : "int";
   }
   if (first.type === "op" && (first.value === "[" || first.value === "{")) {
      const closing = first.value === "[" ? "]" : "}";
      let depth = 0;
      for (let index = 0; index < tokens.length; index += 1) {
         const token = tokens[index];
         if (token.type === "op" && "([{".includes(token.value)) {
            depth += 1;
         } else if (token.type === "op" && ")]}".includes(token.value)) {
            depth -= 1;
            if (depth === 0) {
               // The first bracket must close at the very end, so `[1][0]` is not a list literal.
               return index === tokens.length - 1 && token.value === closing ? (first.value === "[" ? "list" : "dict") : undefined;
            }
         }
      }
   }
   return undefined;
}

const descriptions: Record<ValueType, string> = {
   string: "a string",
   int: "an integer",
   float: "a float",
   boolean: "a boolean",
   none: "none",
   list: "a list",
   dict: "a dictionary",
};

// Python accepts a boolean where an integer is expected, and an integer where a float is; Jinja tests any value for truth.
function isCompatible(expected: ValueType, actual: ValueType): boolean {
   if (expected === actual) {
      return true;
   }
   if (expected === "int") {
      return actual === "boolean";
   }
   if (expected === "float") {
      return actual === "int" || actual === "boolean";
   }
   if (expected === "boolean") {
      return actual === "int" || actual === "float" || actual === "none";
   }
   return false;
}

function listOf(values: readonly string[], conjunction: string): string {
   return values.length < 2 ? values.join("") : `${values.slice(0, -1).join(", ")} ${conjunction} ${values[values.length - 1]}`;
}

/**
 * Checks the arguments of a call of a standard filter against its signature.
 *
 * Reported: more or fewer arguments than the filter takes, a keyword argument the filter does
 * not have, an argument given twice (by position and by keyword, or by keyword twice), a
 * positional argument after a keyword argument, a required argument that is missing, and a
 * literal argument of the wrong type or with a value the filter does not accept. Values that
 * are not literals are never checked, since their type is only known when rendering.
 *
 * @param name Name of the filter.
 * @param start Start offset of the filter name, where problems about the call as a whole are placed.
 * @param end End offset of the filter name.
 * @param args The arguments of the call, in order.
 * @returns The problems found, positioned by document offsets.
 */
export function checkFilterArguments(name: string, start: number, end: number, args: readonly FilterArgument[]): FilterIssue[] {
   if (!hasFilterSignature(name) || args.some((argument) => argument.star)) {
      return [];
   }
   const signature = filterSignatures[name];

   const issues: FilterIssue[] = [];
   const [min, max] = getFilterArity(name)!;
   if (args.length < min || args.length > max) {
      const expected = min === max ? `${min}` : max === Infinity ? `at least ${min}` : `${min} to ${max}`;
      issues.push({
         start,
         end,
         message: `Filter '${name}' takes ${expected} argument${max === 1 && min === 1 ? "" : "s"} (${args.length} given).`,
         severity: "error",
         code: "jinja.filter-arguments",
      });
      return issues;
   }

   const { parameters, passthrough } = signature;
   const bound = new Map<string, FilterArgument>();
   let position = 0;
   let seenKeyword = false;

   for (const argument of args) {
      const first = argument.name ?? argument.value[0];
      const last = argument.value[argument.value.length - 1] ?? argument.name;
      if (!first || !last) {
         continue;
      }

      if (!argument.name) {
         if (seenKeyword) {
            issues.push({ start: first.start, end: last.end, message: "A positional argument cannot follow a keyword argument.", severity: "error", code: "jinja.filter-arguments" });
            continue;
         }
         const parameter = parameters[position];
         position += 1;
         if (parameter) {
            bound.set(parameter.name, argument);
         }
         continue;
      }

      seenKeyword = true;
      const keyword = argument.name;
      const parameter = parameters.find((candidate) => candidate.name === keyword.value);
      if (!parameter) {
         if (!passthrough) {
            const near = parameters.find((candidate) => candidate.name.length >= 3 && isOneEditAway(keyword.value, candidate.name));
            const hint = near ? ` Did you mean '${near.name}'?` : "";
            issues.push({
               start: keyword.start,
               end: keyword.end,
               message: `Filter '${name}' has no argument '${keyword.value}'.${hint} Its arguments are: ${listOf(parameters.map((item) => item.name), "and")}.`,
               severity: "error",
               code: "jinja.filter-arguments",
            });
         }
         continue;
      }
      if (bound.has(parameter.name)) {
         issues.push({
            start: keyword.start,
            end: keyword.end,
            message: `Filter '${name}' got more than one value for argument '${parameter.name}'.`,
            severity: "error",
            code: "jinja.filter-arguments",
         });
         continue;
      }
      bound.set(parameter.name, argument);
   }

   for (const parameter of parameters) {
      if (parameter.required && !bound.has(parameter.name) && issues.length === 0) {
         issues.push({ start, end, message: `Filter '${name}' is missing the required argument '${parameter.name}'.`, severity: "error", code: "jinja.filter-arguments" });
      }
   }

   for (const parameter of parameters) {
      const argument = bound.get(parameter.name);
      if (argument && argument.value.length > 0) {
         issues.push(...checkValue(name, parameter, argument.value));
      }
   }
   return issues;
}

function checkValue(filter: string, parameter: FilterParameter, value: readonly ArgumentToken[]): FilterIssue[] {
   const actual = getLiteralType(value);
   if (actual === undefined) {
      return [];
   }
   const range = { start: value[0].start, end: value[value.length - 1].end };

   const types = parameter.types;
   if (types && !types.some((expected) => isCompatible(expected, actual))) {
      const onlyFlag = types.length === 1 && types[0] === "boolean";
      const wanted = onlyFlag ? "a boolean (true or false)" : listOf(types.map((type) => (type === "float" ? "a number" : descriptions[type])), "or");
      const note = onlyFlag && actual === "string" ? " A non-empty string is always true, even \"false\"." : "";
      return [
         {
            ...range,
            message: `Filter '${filter}': argument '${parameter.name}' expects ${wanted}, but ${descriptions[actual]} was given.${note}`,
            // A wrong flag still renders, so it is a warning; a wrong number, name or text breaks rendering.
            severity: onlyFlag ? "warning" : "error",
            code: "jinja.filter-argument-type",
         },
      ];
   }

   if (parameter.values && actual === "string") {
      const given = value[0].value;
      if (!parameter.values.includes(given)) {
         return [
            {
               ...range,
               message: `Filter '${filter}': argument '${parameter.name}' must be ${listOf(parameter.values.map((item) => `'${item}'`), "or")}, not '${given}'.`,
               severity: "error",
                              code: "jinja.filter-argument-type",
            },
         ];
      }
   }
   return [];
}

// True when the names differ by one inserted, removed or replaced character.
function isOneEditAway(left: string, right: string): boolean {
   if (Math.abs(left.length - right.length) > 1) {
      return false;
   }
   let index = 0;
   while (index < left.length && index < right.length && left[index] === right[index]) {
      index += 1;
   }
   if (left.length === right.length) {
      return left.slice(index + 1) === right.slice(index + 1);
   }
   const [shorter, longer] = left.length < right.length ? [left, right] : [right, left];
   return shorter.slice(index) === longer.slice(index + 1);
}
