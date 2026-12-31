import { getDefaultSmallFont } from "../graphics/ui-fonts";
import type { LayerContext } from "../ui/layers";
import { drawRightValueMenuItem, openModalMenu, type MenuItem } from "../ui/menu";
import { isReadable, SPOKEN_LANGUAGES, type SpokenLanguage } from "./languages";

/** A choice besides the languages, listed first. */
export type OtherChoice<T extends string> = { value: T; label: string };

/**
 * A menu row that shows a language and opens the list to change it: the
 * wearer's own languages first, then every one by the name its speakers give
 * it, dim where nothing here understands it (picking it says what would).
 */
export function languageMenuItem<T extends string = never>(options: {
  label: string;
  languages: readonly SpokenLanguage[];
  current: () => SpokenLanguage | T;
  /** The wearer's languages. */
  first: () => readonly SpokenLanguage[];
  other?: () => OtherChoice<T> | null;
  understood: (language: SpokenLanguage) => boolean;
  onPick: (language: SpokenLanguage | T) => void;
}): MenuItem {
  const { label, current } = options;
  return {
    label,
    onSelect: (ctx) => openLanguages(ctx),
    render: ({ image, x, y, width, disabled }) => {
      const value = current();
      const other = options.other?.();
      drawRightValueMenuItem(image, getDefaultSmallFont(), x, y, width, label,
        value in SPOKEN_LANGUAGES ? SPOKEN_LANGUAGES[value as SpokenLanguage].name : other?.label ?? "", disabled);
    },
  };

  function openLanguages(ctx: LayerContext): void {
    const row = (value: SpokenLanguage | T, own: string, name: string, understood: boolean): MenuItem => ({
      label: own,
      onSelect: (menu) => {
        menu.stack.pop();
        options.onPick(value);
      },
      render: ({ image, x, y, width }) => drawRightValueMenuItem(image, getDefaultSmallFont(), x, y, width, own, name === own ? "" : name, !understood),
    });
    const first = [...new Set(options.first())];
    const codes = [...first, ...options.languages.filter((code) => !first.includes(code))];
    const other = options.other?.();
    const values: (SpokenLanguage | T)[] = [...(other ? [other.value] : []), ...codes];
    const items = [
      ...(other ? [row(other.value, other.label, other.label, true)] : []),
      ...codes.map((code) => row(code, isReadable(code) ? SPOKEN_LANGUAGES[code].own : SPOKEN_LANGUAGES[code].name, SPOKEN_LANGUAGES[code].name, options.understood(code))),
    ];
    openModalMenu(ctx, label, items, Math.max(0, values.indexOf(current())));
  }
}
