/**
 * Spellcheck dialect table (the bundled app's `languages` list): display
 * names for the dictionary language/region pairs the core's misspelling
 * diagnostics reference through their payload (`"en-US"`). Each language's
 * default dictionary carries no region; further entries name specific
 * regions. The misspelling hover uses it to say which dialect the word was
 * spellchecked in ("English (United States)") and whether the language even
 * has region-specific dictionaries.
 */
export interface SpellLanguage {
  name: string;
  lang: string;
  region?: string;
}

export const SPELL_LANGUAGES: SpellLanguage[] = [
  { name: 'Armenian (Western)', lang: 'hyw' },
  { name: 'Armenian', lang: 'hy' },
  { name: 'Breton', lang: 'br' },
  { name: 'Bulgarian', lang: 'bg' },
  { name: 'Catalan', lang: 'ca' },
  { name: 'Croatian', lang: 'hr' },
  { name: 'Danish', lang: 'da' },
  { name: 'Dutch', lang: 'nl' },
  { name: 'English (United States)', lang: 'en' },
  { name: 'English (Australian)', lang: 'en', region: 'AU' },
  { name: 'English (Canadian)', lang: 'en', region: 'CA' },
  { name: 'English (South Africa)', lang: 'en', region: 'ZA' },
  { name: 'English (United Kingdom)', lang: 'en', region: 'GB' },
  { name: 'Estonian', lang: 'et' },
  { name: 'Faroese', lang: 'fo' },
  { name: 'French', lang: 'fr' },
  { name: 'Georgian', lang: 'ka' },
  { name: 'German', lang: 'de' },
  { name: 'Greek', lang: 'el' },
  { name: 'Hungarian', lang: 'hu' },
  { name: 'Korean', lang: 'ko' },
  { name: 'Latvian', lang: 'lv' },
  { name: 'Lithuanian', lang: 'lt' },
  { name: 'Nepali', lang: 'ne' },
  { name: 'Persian', lang: 'fa' },
  { name: 'Polish', lang: 'pl' },
  { name: 'Portuguese (Brazilian)', lang: 'pt' },
  { name: 'Portuguese (Portugal)', lang: 'pt', region: 'PT' },
  { name: 'Romanian', lang: 'ro' },
  { name: 'Russian', lang: 'ru' },
  { name: 'Serbian', lang: 'sr' },
  { name: 'Slovak', lang: 'sk' },
  { name: 'Slovenian', lang: 'sl' },
  { name: 'Spanish', lang: 'es' },
  { name: 'Spanish (Argentina)', lang: 'es', region: 'AR' },
  { name: 'Spanish (Bolivia)', lang: 'es', region: 'BO' },
  { name: 'Spanish (Chile)', lang: 'es', region: 'CL' },
  { name: 'Spanish (Colombia)', lang: 'es', region: 'CO' },
  { name: 'Spanish (Costa Rica)', lang: 'es', region: 'CR' },
  { name: 'Spanish (Cuba)', lang: 'es', region: 'CU' },
  { name: 'Spanish (Dominican Republic)', lang: 'es', region: 'DO' },
  { name: 'Spanish (Ecuador)', lang: 'es', region: 'EC' },
  { name: 'Spanish (Spain)', lang: 'es', region: 'ES' },
  { name: 'Spanish (Guatemala)', lang: 'es', region: 'GT' },
  { name: 'Spanish (Honduras)', lang: 'es', region: 'HN' },
  { name: 'Spanish (Mexico)', lang: 'es', region: 'MX' },
  { name: 'Spanish (Nicaragua)', lang: 'es', region: 'NI' },
  { name: 'Spanish (Panama)', lang: 'es', region: 'PA' },
  { name: 'Spanish (Peru)', lang: 'es', region: 'PE' },
  { name: 'Spanish (Philippines)', lang: 'es', region: 'PH' },
  { name: 'Spanish (Puerto Rico)', lang: 'es', region: 'PR' },
  { name: 'Spanish (Paraguay)', lang: 'es', region: 'PY' },
  { name: 'Spanish (El Salvador)', lang: 'es', region: 'SV' },
  { name: 'Spanish (United States)', lang: 'es', region: 'US' },
  { name: 'Spanish (Uruguay)', lang: 'es', region: 'UY' },
  { name: 'Spanish (Venezuela)', lang: 'es', region: 'VE' },
  { name: 'Swedish', lang: 'sv' },
  { name: 'Turkish', lang: 'tr' },
  { name: 'Welsh', lang: 'cy' },
];

/** The public typst reference docs (the bundled app's CONFIG.REFERENCE_URL
 * base); the hover's language/region hints deep-link into the text rule. */
export const REFERENCE_URL = 'https://typst.app/docs/reference';
