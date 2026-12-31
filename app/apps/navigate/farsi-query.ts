/**
 * Farsi destinations. Apple Maps finds places outside Iran by their Latin
 * names only: "گلدن گیت پارک" finds nothing, "golden git park" finds the park
 * and "valmart" finds Walmart, so a spelling close to the sound is enough.
 * Common words are translated and the rest is spelled out letter by letter.
 */

/** Words for kinds of places, which go last in English: "پارک گلدن گیت" is "Golden Gate Park". */
const KINDS: Record<string, string> = {
  "پارک": "park", "فرودگاه": "airport", "ایستگاه": "station", "دانشگاه": "university", "بیمارستان": "hospital",
  "موزه": "museum", "کتابخانه": "library", "کتابخونه": "library", "هتل": "hotel", "رستوران": "restaurant", "خیابان": "street",
  "خیابون": "street", "بلوار": "boulevard", "بزرگراه": "highway", "میدان": "square", "پل": "bridge", "ساحل": "beach",
  "مدرسه": "school", "دبیرستان": "high school", "کالج": "college", "استادیوم": "stadium", "ورزشگاه": "stadium",
  "سینما": "cinema", "تئاتر": "theater", "کلیسا": "church", "مسجد": "mosque", "بانک": "bank", "مرکز": "center",
  "داروخانه": "pharmacy", "داروخونه": "pharmacy", "کافه": "cafe", "فروشگاه": "store", "مغازه": "store", "پارکینگ": "parking",
  "سوپرمارکت": "supermarket", "درمانگاه": "clinic", "باشگاه": "gym", "زو": "zoo", "باغ‌وحش": "zoo", "آکواریوم": "aquarium",
};
const WORDS: Record<string, string> = {
  "قهوه": "coffee", "غذا": "food", "ناهار": "lunch", "شام": "dinner", "صبحانه": "breakfast", "پیتزا": "pizza", "کباب": "kebab",
  "ایرانی": "persian", "بنزین": "gas", "پمپ": "", "خرید": "shopping", "قطار": "train", "مترو": "metro", "اتوبوس": "bus",
  "بین‌المللی": "international", "شمالی": "north", "جنوبی": "south", "شرقی": "east", "غربی": "west", "بزرگ": "grand",
  "سان": "san", "سن": "san", "سنت": "saint", "لس": "los", "نیو": "new", "نیویورک": "new york", "فرانسیسکو": "francisco",
  "آنجلس": "angeles", "گلدن": "golden", "گیت": "gate", "استار": "star", "استارباکس": "starbucks", "والمارت": "walmart",
  "تارگت": "target", "کاستکو": "costco", "کاسکو": "costco", "مک‌دونالد": "mcdonald's", "مکدونالد": "mcdonald's", "اپل": "apple",
  "استور": "store", "سنتر": "center", "سیتی": "city", "داون‌تاون": "downtown", "داونتاون": "downtown", "تایمز": "times",
  "اسکوئر": "square", "اسکوار": "square", "سنترال": "central", "یونیون": "union", "استیشن": "station", "ایرپورت": "airport",
  "استریت": "street", "مارکت": "market", "اونیو": "avenue", "خیابانِ": "street", "به": "", "برو": "", "بریم": "", "منو": "", "ببر": "", "نزدیکترین": "",
  "نزدیک‌ترین": "", "نزدیک": "", "یک": "", "یه": "", "در": "", "تو": "", "توی": "",
};
/** Compounds read as one: "پمپ بنزین" is a gas station, "مک دونالد" one name. */
const PHRASES: [string, string][] = [
  ["پمپ بنزین", "gas station"], ["مرکز خرید", "shopping mall"], ["مک دونالد", "mcdonald's"], ["ایستگاه مترو", "metro station"],
  ["ایستگاه اتوبوس", "bus stop"], ["ایستگاه قطار", "train station"], ["باغ وحش", "zoo"], ["داون تاون", "downtown"],
  ["دستگاه خودپرداز", "atm"], ["خودپرداز", "atm"], ["لس آنجلس", "los angeles"], ["نیو یورک", "new york"],
];
const LETTERS: Record<string, string> = {
  "ا": "a", "آ": "a", "أ": "a", "ب": "b", "پ": "p", "ت": "t", "ث": "s", "ج": "j", "چ": "ch", "ح": "h", "خ": "kh", "د": "d",
  "ذ": "z", "ر": "r", "ز": "z", "ژ": "zh", "س": "s", "ش": "sh", "ص": "s", "ض": "z", "ط": "t", "ظ": "z", "ع": "a", "غ": "gh",
  "ف": "f", "ق": "gh", "ک": "k", "ك": "k", "گ": "g", "ل": "l", "م": "m", "ن": "n", "و": "o", "ه": "h", "ة": "h", "ی": "i",
  "ي": "i", "ئ": "i", "ء": "", "\u200c": "",
};
const FARSI_LETTER = /[\u0600-\u06ff]/;
/** Farsi (۰-۹) and Arabic (٠-٩) digits start here. */
const DIGIT_BASES = [0x06f0, 0x0660];
/** Vowel marks, and the letter-stretching tatweel. */
const MARKS = /[\u064b-\u0652\u0670\u0640]/g;

export function isFarsi(text: string): boolean {
  return FARSI_LETTER.test(text);
}

function normalize(text: string): string {
  let out = text.replace(MARKS, "").replace(/ي/g, "ی").replace(/ك/g, "ک");
  for (const base of DIGIT_BASES) {
    out = out.replace(new RegExp(`[${String.fromCharCode(base)}-${String.fromCharCode(base + 9)}]`, "g"),
      (digit) => String(digit.charCodeAt(0) - base));
  }
  return out.replace(/[،؛؟!?.,]/g, " ").replace(/\s+/g, " ").trim();
}

function spell(word: string): string {
  let out = "";
  for (let i = 0; i < word.length; i++) {
    const letter = word[i]!;
    // و opens a word as a consonant ("والمارت"), and "اس" before a consonant is how Farsi says "st", "sp".
    if (i === 0 && letter === "و") out += "v";
    else if (i === 0 && letter === "ا" && word[1] === "س" && word.length > 3 && !"ایو".includes(word[2]!)) continue;
    else out += LETTERS[letter] ?? letter;
  }
  return out;
}

/** The query as Apple Maps can look it up; a query without Farsi comes back as it was. */
export function latinQuery(query: string): string {
  if (!isFarsi(query)) return query.trim();
  let text = normalize(query);
  for (const [phrase, english] of PHRASES) text = text.split(phrase).join(english);
  const words = text.split(" ");
  const names: string[] = [];
  const kinds: string[] = [];
  words.forEach((word, index) => {
    const kind = KINDS[word];
    if (kind && index < words.length - 1) kinds.push(kind);
    else names.push(kind ?? WORDS[word] ?? (isFarsi(word) ? spell(word) : word));
  });
  return [...names, ...kinds].filter(Boolean).join(" ");
}

/** Home and Work as they are said in Farsi, by the name the saved place has. */
const SAVED_NAMES: Record<string, string> = {
  "خانه": "home", "خونه": "home", "منزل": "home", "کار": "work", "سر کار": "work", "محل کار": "work", "اداره": "work", "شرکت": "work",
};
export function savedNameFor(query: string): string {
  const said = normalize(query).replace(/^(برو به|برو|بریم) /, "");
  return SAVED_NAMES[said] ?? query.trim().toLowerCase();
}
