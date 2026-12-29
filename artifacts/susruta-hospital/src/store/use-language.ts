import { create } from 'zustand';
import { LANGUAGE_KEY, readLanguage, saveLanguage } from '@/lib/language-preference';

type Language = 'en' | 'te';

interface LanguageState {
  lang: Language;
  setLanguage: (lang: Language) => void;
  toggleLanguage: () => void;
}

export const useLanguage = create<LanguageState>((set) => ({
  lang: readLanguage(),
  setLanguage: (lang) => { saveLanguage(lang); set({ lang }); },
  toggleLanguage: () => set((state) => {
    const lang = state.lang === 'en' ? 'te' : 'en';
    saveLanguage(lang);
    return { lang };
  }),
}));

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === LANGUAGE_KEY || event.key === null) {
      useLanguage.setState({ lang: readLanguage() });
    }
  });
}
