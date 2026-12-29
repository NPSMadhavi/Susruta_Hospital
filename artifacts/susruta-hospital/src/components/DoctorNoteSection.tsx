import React, { useEffect, useRef } from "react";
import { pt, usePatientLanguage } from "@/lib/patient-i18n";
import { motion, useReducedMotion } from "framer-motion";
import drPhoto from "@assets/Dr_Murali_Krishna_1773837837953.jpeg";
interface NoteItem {
  question: string;
  answer: string;
}

const DOCTOR_NOTES: NoteItem[] = [
  {
    question: "doctor_note.question_0",
    answer: "doctor_note.answer_0",
  },
  {
    question: "doctor_note.question_1",
    answer: "doctor_note.answer_1",
  },
  {
    question: "doctor_note.question_2",
    answer: "doctor_note.answer_2",
  },
  {
    question: "doctor_note.question_3",
    answer: "doctor_note.answer_3",
  },
];

export function DoctorNoteSection() {
  const lang = usePatientLanguage();
  const reducedMotion = useReducedMotion();
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const resetHeights = () =>
      sectionRef.current
        ?.querySelectorAll<HTMLElement>(".doctor-note-band")
        .forEach((row) => row.style.removeProperty("min-height"));
    resetHeights();
    window.addEventListener("resize", resetHeights);
    return () => window.removeEventListener("resize", resetHeights);
  }, [lang]);

  const preserveRowHeight = (element: HTMLElement) => {
    if (window.matchMedia("(min-width: 1024px)").matches)
      element.style.minHeight = `${element.offsetHeight}px`;
  };
  return (
    <section
      ref={sectionRef}
      aria-labelledby="doctor-note-heading"
      className="doctor-note-section overflow-hidden bg-[#f5f2e9] pt-10 pb-12 md:pt-15 md:pb-16"
      style={{ fontFamily: "'DM Sans', sans-serif" }}
    >
      {/* Centered Header */}
      <motion.div
        initial={reducedMotion ? false : { opacity: 0, y: 20 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.3 }}
        transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
        className="doctor-note-header mx-auto mb-7 max-w-[1360px] px-5 text-center md:mb-[42px] md:px-6"
      >
        <p className="doctor-note-kicker m-0 mb-2.5 text-xs leading-[1.5] font-semibold tracking-[1.8px] text-[#a65d3b] uppercase md:text-[15px] md:tracking-[2.4px]">
          {pt("doctor_note.label")}
        </p>
        <h2
          id="doctor-note-heading"
          className="doctor-note-title m-0 text-[32px] leading-[1.2] font-bold text-[#143628] md:text-[44px]"
          style={{ fontFamily: "'DM Serif Display', Georgia, serif" }}
        >
          {pt("doctor_note.heading")}
        </h2>
        <p className="doctor-note-subtitle m-0 mt-2 text-base leading-[1.5] text-[#5c6b63] md:text-xl">
          {pt("doctor_note.subtitle")}
        </p>
      </motion.div>

      {/* Four Q&A Rows with One-by-One Scroll Reveal */}
      <div className="doctor-note-bands flex flex-col gap-3.5 md:gap-[18px]">
        {DOCTOR_NOTES.map((item, idx) => (
          <motion.article
            key={item.question}
            tabIndex={0}
            aria-labelledby={`doctor-note-question-${idx}`}
            onPointerEnter={(event) => {
              if (event.pointerType === "mouse")
                preserveRowHeight(event.currentTarget);
            }}
            onFocus={(event) => preserveRowHeight(event.currentTarget)}
            initial={reducedMotion ? false : { opacity: 0, y: 24 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.2 }}
            transition={{
              duration: reducedMotion ? 0 : 0.55,
              delay: reducedMotion ? 0 : idx * 0.12,
              ease: [0.22, 1, 0.36, 1],
            }}
            className={`doctor-note-band box-border min-h-[130px] w-[calc(100%-16px)] p-6 transition-[width] duration-[420ms] ease-[cubic-bezier(.22,1,.36,1)] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-[-2px] focus-visible:outline-[#b96b43] motion-reduce:transition-none motion-reduce:duration-0 md:w-[94%] md:px-8 md:py-[26px] lg:w-[76.4%] lg:px-[52px] lg:py-7 lg:focus-visible:w-[79.2%] [@media(min-width:1024px)_and_(hover:hover)_and_(pointer:fine)]:hover:w-[79.2%] ${
              idx % 2 === 0
                ? "doctor-note-band-peach mr-auto rounded-r-[28px] bg-[linear-gradient(90deg,#fae7df,#f4d9cc)] md:rounded-r-[999px] lg:pl-[max(48px,calc((100vw_-_1360px)/2))]"
                : "doctor-note-band-sage ml-auto rounded-l-[28px] bg-[linear-gradient(90deg,#dbeadd,#eaf3ed)] md:rounded-l-[999px] lg:pr-[max(48px,calc((100vw_-_1360px)/2))]"
            }`}
          >
            <div className="doctor-note-band-content grid min-w-0 grid-cols-[minmax(0,1fr)] items-center gap-[18px] md:grid-cols-[40%_minmax(0,1fr)] md:gap-0 lg:grid-cols-[43.6%_minmax(0,1fr)]">
              <div className="doctor-note-question min-w-0 md:pr-6 lg:pr-[52px]">
                <p
                  className={`doctor-note-eyebrow m-0 mb-1 flex items-center gap-[11px] font-semibold tracking-[2.3px] text-[#ad6541] uppercase ${lang === "te" ? "text-[13px] leading-[1.75]!" : "text-xs leading-[1.5] md:text-sm"}`}
                >
                  <span
                    aria-hidden="true"
                    className="text-[15px] text-[#cf6c43]"
                  >
                    ✦
                  </span>
                  {pt("doctor_note.i_asked")}
                </p>
                <h3
                  id={`doctor-note-question-${idx}`}
                  className={`m-0 font-bold text-[#0b2c22] [overflow-wrap:anywhere] ${lang === "te" ? "text-xl leading-[1.65]!" : "text-xl leading-[1.4] md:text-[22px]"}`}
                  style={{ fontFamily: "'DM Serif Display', Georgia, serif" }}
                >
                  “{pt(item.question)}”
                </h3>
              </div>
              <div className="doctor-note-answer min-w-0 border-t border-[#b5b9aa99] pt-4 md:border-t-0 md:border-l md:pt-0 md:pl-6 lg:pl-9">
                <p
                  className={`doctor-note-eyebrow m-0 mb-1 flex items-center gap-[11px] font-semibold tracking-[2.3px] text-[#ad6541] uppercase ${lang === "te" ? "text-[13px] leading-[1.75]!" : "text-xs leading-[1.5] md:text-sm"}`}
                >
                  <span
                    aria-hidden="true"
                    className="text-[15px] text-[#cf6c43]"
                  >
                    ✦
                  </span>
                  {pt("doctor_note.god_replied")}
                </p>
                <p
                  className={`doctor-note-answer-text m-0 font-normal text-[#5c6b63] [overflow-wrap:anywhere] ${lang === "te" ? "text-base leading-[1.8]! md:text-lg" : "text-base leading-[1.7] md:text-lg lg:text-xl"}`}
                >
                  “{pt(item.answer)}”
                </p>
              </div>
            </div>
          </motion.article>
        ))}
      </div>

      {/* Centered Doctor Profile Card */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.3 }}
        transition={{ duration: 0.55, delay: 0.2, ease: [0.22, 1, 0.36, 1] }}
        className="doctor-note-profile max-w-5xl mx-auto px-4 mt-10 md:mt-12 flex justify-center"
      >
        <div className="inline-flex items-center gap-4 bg-white rounded-2xl px-5 sm:px-6 py-4 shadow-[0_12px_36px_rgba(20,54,40,0.07)] border border-[#ECE4DA]/80 max-w-full">
          <img
            src={drPhoto}
            alt={pt("doctor.name")}
            className="w-14 h-14 sm:w-16 sm:h-16 rounded-full object-cover border-2 border-[#F3E9DD] shrink-0"
          />
          <div className="text-left min-w-0">
            <h3 className="font-serif font-bold text-base sm:text-lg text-[#143628] leading-snug">
              {pt("doctor.name")}
            </h3>
            <p className="text-xs sm:text-[13px] text-[#5C6B63] mt-0.5">
              {pt("public.b_a_m_s_gold_medalist_m_d_ph_d_2")}
            </p>
            <p className="text-xs sm:text-[13px] text-[#143628] mt-0.5">
              <span className="font-bold tracking-wide">
                {pt("doctor_note.hospital")}
              </span>
              , {pt("doctor_note.city")}
            </p>
          </div>
        </div>
      </motion.div>
    </section>
  );
}
