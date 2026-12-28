import React from "react";
import { motion } from "framer-motion";
import { CornerDownRight } from "lucide-react";
import drPhoto from "@assets/Dr_Murali_Krishna_1773837837953.jpeg";

interface NoteItem {
  question: string;
  answer: string;
}

const DOCTOR_NOTES: NoteItem[] = [
  {
    question: "Why me in this situation?",
    answer:
      "Recall your fun times, you never then said why me & you are not alone in any situation in life, there are many in the same boat.",
  },
  {
    question: "How long would this last?",
    answer: "Everything is temporary and this too shall pass.",
  },
  {
    question: "Why don\u2019t you cure me of my suffering?",
    answer:
      "I have provided for an inbuilt mechanism of mind over body. Your mind is so strong that if trained it can help you tide over all sufferings.",
  },
  {
    question: "I need to get rid of my disease quickly, I need your help?",
    answer:
      "You have already helped yourself. You are at the right place. Your doctor shall treat you. You must exhibit faith and patience. Bless you!",
  },
];

export function DoctorNoteSection() {
  return (
    <section
      aria-labelledby="doctor-note-heading"
      className="pt-6 md:pt-16 pb-16 md:pb-20 px-4 sm:px-6 lg:px-10 bg-[#F5F2E9]"
    >
      <div className="max-w-5xl mx-auto">
        {/* Centered Header */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
          className="text-center mb-10 md:mb-12"
        >
          <p className="text-[11px] sm:text-xs font-bold uppercase tracking-[2.4px] text-[#A65D3B] mb-5">
            A NOTE FROM THE DOCTOR
          </p>
          <h2
            id="doctor-note-heading"
            className="text-3xl sm:text-4xl md:text-[42px] font-serif font-bold text-[#143628] leading-tight"
          >
            I Asked God . . . .
          </h2>
          <p className="text-sm sm:text-base text-[#5C6B63] mt-2.5">
            Words of hope and healing for every patient
          </p>
        </motion.div>

        {/* Four Q&A Rows with One-by-One Scroll Reveal */}
        <div className="space-y-1">
          {DOCTOR_NOTES.map((item, idx) => (
            <motion.div
              key={item.question}
              initial={{ opacity: 0, y: 24 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.2 }}
              transition={{
                duration: 0.55,
                delay: idx * 0.16,
                ease: [0.22, 1, 0.36, 1],
              }}
              className={`group px-5 sm:px-7 py-5 md:py-6 rounded-2xl border border-transparent transition-all duration-300 hover:bg-white hover:shadow-[0_10px_32px_rgba(20,54,40,0.06)] hover:border-[#EDE5DA]/80 ${
                idx < DOCTOR_NOTES.length - 1
                  ? "border-b-[#E7DED2] rounded-b-none hover:rounded-b-2xl hover:border-b-[#EDE5DA]/80"
                  : ""
              }`}
            >
                <div className="flex flex-col md:grid md:grid-cols-[minmax(250px,0.92fr)_auto_1.28fr] items-start md:items-center gap-3.5 md:gap-6">
                  {/* Left: Question */}
                  <div className="flex items-stretch gap-3.5">
                    <span
                      aria-hidden="true"
                      className="w-[2.5px] rounded-full bg-[#D26A3D] shrink-0 self-stretch my-0.5"
                    />
                    <p className="font-serif text-[16.5px] sm:text-[17.5px] leading-snug">
                      <span className="text-[#D26A3D] font-semibold">
                        I asked God,{" "}
                      </span>
                      <span className="text-[#143628] font-bold">
                        &ldquo;{item.question}&rdquo;
                      </span>
                    </p>
                  </div>

                  {/* Center: Circular Arrow Icon */}
                  <div className="pl-4 md:pl-0 flex items-center justify-center shrink-0">
                    <span className="w-7 h-7 rounded-full bg-[#FDEEE7] border border-[#F7D7C7]/70 flex items-center justify-center text-[#D26A3D]">
                      <CornerDownRight size={14} strokeWidth={2.2} />
                    </span>
                  </div>

                  {/* Right: Answer */}
                  <p className="pl-4 md:pl-0 text-[14.5px] sm:text-[15px] leading-relaxed text-[#4A5A52]">
                    <span className="text-[#D26A3D] font-semibold">
                      God replied,{" "}
                    </span>
                    <span>&ldquo;{item.answer}&rdquo;</span>
                  </p>
                </div>
              </motion.div>
          ))}
        </div>

        {/* Centered Doctor Profile Card */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: 0.55, delay: 0.2, ease: [0.22, 1, 0.36, 1] }}
          className="mt-10 md:mt-12 flex justify-center"
        >
          <div className="inline-flex items-center gap-4 bg-white rounded-2xl px-5 sm:px-6 py-4 shadow-[0_12px_36px_rgba(20,54,40,0.07)] border border-[#ECE4DA]/80 max-w-full">
            <img
              src={drPhoto}
              alt="Dr. P. Murali Krishna"
              className="w-14 h-14 sm:w-16 sm:h-16 rounded-full object-cover border-2 border-[#F3E9DD] shrink-0"
            />
            <div className="text-left min-w-0">
              <h3 className="font-serif font-bold text-base sm:text-lg text-[#143628] leading-snug">
                Dr. P. Murali Krishna
              </h3>
              <p className="text-xs sm:text-[13px] text-[#5C6B63] mt-0.5">
                B.A.M.S. (Gold Medalist) &middot; M.D. &middot; Ph.D.
              </p>
              <p className="text-xs sm:text-[13px] text-[#143628] mt-0.5">
                <span className="font-bold tracking-wide">
                  SUSRUTHA HOSPITAL
                </span>
                , Tirupathi
              </p>
            </div>
          </div>
        </motion.div>
      </div>
    </section>
  );
}
