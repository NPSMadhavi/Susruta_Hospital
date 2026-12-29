import { pt, usePatientLanguage } from '@/lib/patient-i18n';
import React from "react";
import { motion } from "framer-motion";
import { Shield, ArrowLeft } from "lucide-react";
import logoImg from "@assets/logo_1773840200056.png";

export default function MedicalDisclaimer() {
  usePatientLanguage();
  return (
    <div className="min-h-screen bg-gradient-to-br from-green-50/40 via-white to-green-50/20">

      {/* Header */}
      <div className="bg-[#FFFFFF] text-[#0A2B21]">
        <div className="w-full mx-auto px-[5%] py-5 flex flex-col md:flex-row items-center justify-between gap-3">

          <div className="flex items-center gap-3">
            <img
              src={logoImg}
              alt={pt("hospital.name")}
              className="h-8 w-auto object-contain"
            />
          </div>

          <a
            href="/portal"
            className="flex items-center gap-1.5 text-[#D95B2F] hover:underline text-[16px] md:text-[18px] hover:text-[#D95B2F] transition-colors"
          >
            <ArrowLeft size={18} />{" "}{pt("legal.back_to_portal")}</a>

        </div>
      </div>

      {/* Main Content */}
      <div className="w-full mx-auto bg-[#F5F2E9] px-[7%] py-12">

        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
        >

          {/* Title */}
          <div className="flex items-center gap-3 mb-8">

            <div className="w-12 h-12 rounded-2xl bg-[#D95B2F]/10 flex items-center justify-center">
              <Shield size={22} className="text-[#D95B2F]" />
            </div>

            <div>
              <h1 className="text-[22px] md:text-[24px] font-bold text-[#0A2B21]">{pt("auth.privacy_medical_data_disclaimer")}</h1>

              <p className="text-[16px] md:text-[18px] text-gray-500 mt-0.5">{pt("legal.susruta_hospital_patient_portal")}</p>
            </div>

          </div>

          <div className="space-y-8 text-[16px] md:text-[18px] text-gray-700 leading-relaxed">

            {/* Section 1 */}
            <section>
              <h2 className="!text-[20px] font-bold text-[#0A2B21] mb-3 flex items-center gap-2">
                <span className="w-7 h-7 rounded-full bg-[#D95B2F] text-white text-[16px] md:text-[18px] font-bold flex items-center justify-center shrink-0">
                  1
                </span>{pt("legal.purpose_of_data_collection")}</h2>

              <p className="text-[16px] md:text-[18px] mb-3">{pt("legal.this_platform_allows_patients_to_securely_submit_their_personal_details_and_medical_reports_for_the_")}{" "}<strong>{pt("legal.dr_murali_krishna_parasaram")}</strong>.
              </p>

              <p className="text-[16px] md:text-[18px] mb-2">{pt("legal.the_information_collected_is_used_only_to")}</p>

              <ul className="text-[16px] md:text-[18px] space-y-1.5 ml-4">
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.review_medical_history_and_reports")}</li>
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.provide_consultation_guidance_and_recommendations")}</li>
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.maintain_records_for_future_follow_up_consultations")}</li>
              </ul>
            </section>

            {/* Section 2 */}
            <section>
              <h2 className="!text-[20px] font-bold text-[#0A2B21] mb-3 flex items-center gap-2">
                <span className="w-7 h-7 rounded-full bg-[#D95B2F] text-white text-[16px] md:text-[18px] font-bold flex items-center justify-center shrink-0">
                  2
                </span>{pt("legal.nature_of_data_collected")}</h2>

              <p className="text-[16px] md:text-[18px] mb-2">{pt("legal.the_platform_may_collect_and_store")}</p>

              <ul className="text-[16px] md:text-[18px] space-y-1.5 ml-4">
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.name_and_contact_details")}</li>
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.basic_personal_information")}</li>
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.medical_history_and_uploaded_reports")}</li>
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.consultation_notes_and_prescriptions")}</li>
              </ul>

              <p className="text-[16px] md:text-[18px] mt-3 bg-amber-50 border border-amber-100 rounded-xl px-4 py-3 text-amber-800 font-medium">{pt("legal.this_information_is_treated_as_confidential_medical_data")}</p>
            </section>

            {/* Section 3 */}
            <section>
              <h2 className="!text-[20px] font-bold text-[#0A2B21] mb-3 flex items-center gap-2">
                <span className="w-7 h-7 rounded-full bg-[#D95B2F] text-white text-[16px] md:text-[18px] font-bold flex items-center justify-center shrink-0">
                  3
                </span>{pt("legal.consent")}</h2>

              <p className="text-[16px] md:text-[18px] mb-2">{pt("legal.by_registering_on_this_website_and_uploading_your_information_you")}</p>

              <ul className="text-[16px] md:text-[18px] space-y-1.5 ml-4">
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.consent_to_the_collection_and_use_of_your_data_for_consultation_purposes")}</li>
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.confirm_that_the_information_provided_is_accurate_to_the_best_of_your_knowledge")}</li>
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.understand_that_your_data_will_be_reviewed_by_the_doctor_for_medical_guidance")}</li>
              </ul>
            </section>

            {/* Section 4 */}
            <section>
              <h2 className="!text-[20px] font-bold text-[#0A2B21] mb-3 flex items-center gap-2">
                <span className="w-7 h-7 rounded-full bg-[#D95B2F] text-white text-[16px] md:text-[18px] font-bold flex items-center justify-center shrink-0">
                  4
                </span>{pt("legal.confidentiality_data_protection")}</h2>

              <p className="text-[16px] md:text-[18px] mb-2">{pt("legal.we_take_reasonable_steps_to_protect_your_personal_and_medical_information_from_unauthorized_access_m")}</p>

              <ul className="text-[16px] md:text-[18px] space-y-1.5 ml-4">
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.not_be_shared_with_third_parties_for_marketing_purposes")}</li>
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.not_be_sold_or_commercially_distributed")}</li>
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.be_accessible_only_to_authorised_personnel_involved_in_your_consultation")}</li>
              </ul>
            </section>

            {/* Section 5 */}
            <section>
              <h2 className="!text-[20px] font-bold text-[#0A2B21] mb-3 flex items-center gap-2">
                <span className="w-7 h-7 rounded-full bg-[#D95B2F] text-white text-[16px] md:text-[18px] font-bold flex items-center justify-center shrink-0">
                  5
                </span>{pt("legal.data_storage_access")}</h2>

              <ul className="text-[16px] md:text-[18px] space-y-1.5 ml-4">
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.your_records_will_be_stored_securely_within_the_system")}</li>
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.you_may_access_your_own_records_through_your_login_account")}</li>
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.data_will_be_retained_only_for_as_long_as_necessary_for_consultation_and_follow_up_purposes")}</li>
              </ul>
            </section>

            {/* Section 6 */}
            <section>
              <h2 className="!text-[20px] font-bold text-[#0A2B21] mb-3 flex items-center gap-2">
                <span className="w-7 h-7 rounded-full bg-[#D95B2F] text-white text-[16px] md:text-[18px] font-bold flex items-center justify-center shrink-0">
                  6
                </span>{pt("legal.cross_border_use")}</h2>

              <p className="text-[16px] md:text-[18px]">{pt("legal.as_this_service_is_accessible_internationally_your_data_may_be_accessed_by_the_doctor_from_india_and")}</p>
            </section>

            {/* Section 7 */}
            <section>
              <h2 className="!text-[20px] font-bold text-[#0A2B21] mb-3 flex items-center gap-2">
                <span className="w-7 h-7 rounded-full bg-[#D95B2F] text-white text-[16px] md:text-[18px] font-bold flex items-center justify-center shrink-0">
                  7
                </span>{pt("public.medical_disclaimer")}</h2>

              <p className="text-[16px] md:text-[18px] mb-2">{pt("legal.this_platform_provides_consultation_support_based_on_ayurvedic_principles")}</p>

              <ul className="text-[16px] md:text-[18px] space-y-1.5 ml-4">
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.it_does_not_replace_emergency_or_critical_medical_care")}</li>
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.patients_are_advised_to_consult_local_licensed_medical_practitioners_where_necessary")}</li>
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.no_guarantee_of_outcomes_or_results_is_provided")}</li>
              </ul>
            </section>

            {/* Section 8 */}
            <section>
              <h2 className="!text-[20px] font-bold text-[#0A2B21] mb-3 flex items-center gap-2">
                <span className="w-7 h-7 rounded-full bg-[#D95B2F] text-white text-[16px] md:text-[18px] font-bold flex items-center justify-center shrink-0">
                  8
                </span>{pt("legal.limitation_of_liability")}</h2>

              <p className="text-[16px] md:text-[18px] mb-2">{pt("legal.while_every_effort_is_made_to_provide_appropriate_guidance_the_organisers_and_the_platform_are_not_l")}</p>

              <ul className="text-[16px] md:text-[18px] space-y-1.5 ml-4">
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.individual_health_outcomes")}</li>
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.interpretation_or_misuse_of_medical_advice")}</li>
                <li className="flex items-start gap-2">
                  <span className="text-[#1a3d2b] mt-1">•</span>{pt("legal.decisions_taken_without_proper_consultation")}</li>
              </ul>
            </section>

            {/* Section 9 */}
            <section>
              <h2 className="!text-[20px] font-bold text-[#0A2B21] mb-3 flex items-center gap-2">
                <span className="w-7 h-7 rounded-full bg-[#D95B2F] text-white text-[16px] md:text-[18px] font-bold flex items-center justify-center shrink-0">
                  9
                </span>{pt("legal.updates_to_policy")}</h2>

              <p className="text-[16px] md:text-[18px]">{pt("legal.this_disclaimer_may_be_updated_from_time_to_time_to_reflect_improvements_in_the_platform_or_changes_")}</p>
            </section>

            {/* Section 10 */}
            <section>
              <h2 className="!text-[20px] font-bold text-[#0A2B21] mb-3 flex items-center gap-2">
                <span className="w-7 h-7 rounded-full bg-[#D95B2F] text-white text-[16px] md:text-[18px] font-bold flex items-center justify-center shrink-0">
                  10
                </span>{pt("nav.contact")}</h2>

              <p className="text-[16px] md:text-[18px]">{pt("legal.for_any_questions_regarding_your_data_or_privacy_please_contact_us_at")}{" "}
                <a
                  href="mailto:noreply@susrutahospital.com"
                  className="text-[#1a3d2b] font-medium hover:underline"
                >
                  noreply@susrutahospital.com
                </a>
              </p>
            </section>

          </div>

          {/* Footer note */}
          <div className="mt-12 pt-6 border-t border-gray-200 text-center">
            <p className="text-[14px] md:text-[16px] text-gray-400">{pt("legal.susruta_hospital_119_ramulavari_north_mada_street_tirupati_517_507_effective_from_2024")}</p>
          </div>

        </motion.div>
      </div>
    </div>
  );
}