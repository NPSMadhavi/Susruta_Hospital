import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Globe } from "lucide-react";
import { useLanguage } from "@/store/use-language";
import { patientText } from "@/lib/patient-i18n";

/** One active control in the home desktop navbar or expanded hamburger menu. */
export function LanguageSwitcher() {
  const { lang, setLanguage } = useLanguage();
  return (
    // Non-modal navigation menu: never remove the page scrollbar or compensate its width.
    <Menu.Root modal={false}>
      <Menu.Trigger
        aria-label={patientText("Select language")}
        className="group inline-flex h-10 w-[124px] shrink-0 cursor-pointer items-center justify-between gap-2 rounded-xl border border-[#dedfe2] bg-white px-2.5 text-sm font-semibold text-[#1b252c] outline-none transition-colors hover:border-[#c7c9cc] focus-visible:ring-2 focus-visible:ring-[#D95B2F]/40 focus-visible:ring-offset-2 sm:h-11 sm:w-[136px] sm:px-3"
      >
        <Globe size={18} className="shrink-0" aria-hidden="true" />
        <span lang={lang}>{lang === "te" ? "తెలుగు" : "English"}</span>
        <ChevronDown
          size={16}
          className="shrink-0 transition-transform group-data-[state=open]:rotate-180"
          aria-hidden="true"
        />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          className="z-[100] min-w-[var(--radix-dropdown-menu-trigger-width)] overflow-hidden rounded-2xl border border-[#e2e3e5] bg-white text-[#1b252c] shadow-[0_12px_30px_-10px_rgba(0,0,0,0.25)]"
        >
          <Menu.RadioGroup
            value={lang}
            onValueChange={(value) => setLanguage(value === "te" ? "te" : "en")}
            className="p-1.5"
          >
            {(
              [
                ["en", "English"],
                ["te", "తెలుగు"],
              ] as const
            ).map(([value, label]) => (
              <Menu.RadioItem
                key={value}
                value={value}
                lang={value}
                className="relative flex min-h-11 cursor-pointer select-none items-center rounded-xl py-2.5 pl-3 pr-10 text-sm font-semibold outline-none data-[highlighted]:bg-[#f7f7f6] data-[state=checked]:bg-[#fff3ed]"
              >
                <span>{label}</span>
                <Menu.ItemIndicator className="absolute right-3 inline-flex text-[#D95B2F]">
                  <Check size={18} strokeWidth={2.5} aria-hidden="true" />
                </Menu.ItemIndicator>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
