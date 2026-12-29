import { pt, usePatientLanguage } from '@/lib/patient-i18n';
import React from "react";
import { motion } from "framer-motion";
import { FileText, ArrowLeft } from "lucide-react";
import logoImg from "@assets/logo_1773840200056.png";

const Section = ({ num, title, children }: { num: number; title: string; children: React.ReactNode }) => (
  <section>
   <h2 className="!text-[20px] font-bold text-[#0A2B21] mb-3 flex items-center gap-2">
      <span className="w-7 h-7 rounded-full bg-[#D95B2F] text-white text-[16px] md:text-[18px] font-bold flex items-center justify-center shrink-0">{num}</span>
      {title}
    </h2>
    <div className="text-[16px] md:text-[18px] text-gray-700 leading-relaxed space-y-2">{children}</div>
  </section>
);

const Bullet = ({ children }: { children: React.ReactNode }) => (
  <li className="flex items-start gap-2"><span className="text-[#1a3d2b] mt-1 shrink-0">•</span><span>{children}</span></li>
);

export default function TermsAndConditions() {
  usePatientLanguage();
  return (
    <div className="min-h-screen bg-gradient-to-br from-green-50/40 via-white to-green-50/20">
      <div className="bg-[#FFFFFF] text-[#0A2B21]">
      <div className="w-full mx-auto px-[5%] py-5 flex flex-col md:flex-row items-center justify-between gap-3">
          <img
            src={logoImg}
            alt={pt("hospital.name")}
            className="h-8 w-auto object-contain"
          />

        <a
  href="/portal"
  className="flex items-center gap-1.5 text-[#D95B2F] hover:underline text-[16px] md:text-[18px] hover:text-[#D95B2F] transition-colors"
>
            <ArrowLeft size={18} />{" "}{pt("legal.back_to_portal")}</a>
        </div>
      </div>

      <div className="w-full mx-auto bg-[#D95B2F]/10 px-[7%] py-12">
        <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
          <div className="flex items-center gap-3 mb-8">
            <div className="w-12 h-12 rounded-2xl bg-[#1a3d2b]/10 flex items-center justify-center">
              <FileText size={22} className="text-[#D95B2F]" />
            </div>

            <div>
              <h1 className="text-[22px] md:text-[24px] font-bold text-[#0A2B21]">{pt("auth.terms_conditions")}</h1>
              <p className="text-[16px] md:text-[18px] text-gray-500 mt-0.5">{pt("legal.susruta_hospital_patient_portal_last_updated_january_2025")}</p>
            </div>
          </div>

          <div className="bg-amber-50 border border-amber-200 rounded-2xl px-5 py-4 mb-8 text-[16px] md:text-[18px] text-amber-800">
            <strong>{pt("legal.please_read_these_terms_and_conditions_carefully")}</strong>{" "}{pt("legal.before_using_the_susruta_hospital_patient_portal_by_creating_an_account_or_using_this_platform_you_a")}</div>

          <div className="space-y-8">

            <Section num={1} title={pt("legal.acceptance_of_terms")}>
              <p>{pt("legal.by_accessing_or_using_the_susruta_hospital_patient_portal_portal_you_confirm_that_you_have_read_unde")}</p>
              <p>{pt("legal.these_terms_govern_your_use_of_the_portal_and_services_provided_by")}{" "}<strong>{pt("hospital.name")}</strong>{pt("legal.119_ramulavari_north_mada_street_tirupati_517_507_andhra_pradesh_india")}</p>
            </Section>

            <Section num={2} title={pt("legal.eligibility")}>
              <ul className="space-y-1.5 ml-1">
                <Bullet>{pt("legal.you_must_be_at_least_18_years_of_age_to_register_independently_minors_may_be_registered_by_a_parent_")}</Bullet>
                <Bullet>{pt("legal.you_must_provide_accurate_and_truthful_information_during_registration_and_throughout_your_use_of_th")}</Bullet>
                <Bullet>{pt("legal.you_are_responsible_for_maintaining_the_confidentiality_of_your_account_credentials")}</Bullet>
              </ul>
            </Section>

            <Section num={3} title={pt("legal.nature_of_services")}>
              <p>{pt("legal.the_portal_provides_an_online_platform_to")}</p>
              <ul className="space-y-1.5 ml-1 mt-2">
                <Bullet>{pt("legal.book_and_manage_appointments_with_dr_p_murali_krishna_ayurvedic_physician")}</Bullet>
                <Bullet>{pt("legal.conduct_online_video_consultations_via_a_secure_video_conferencing_system")}</Bullet>
                <Bullet>{pt("legal.upload_medical_documents_and_reports_for_review")}</Bullet>
                <Bullet>{pt("legal.receive_digital_prescriptions_and_doctor_s_notes")}</Bullet>
                <Bullet>{pt("legal.maintain_a_personal_health_record_for_consultation_history")}</Bullet>
              </ul>
              <p className="mt-3 font-medium text-gray-800">{pt("legal.these_services_are_consultative_in_nature_and_are_based_on_traditional_ayurvedic_medicine_principles")}</p>
            </Section>

            <Section num={4} title={pt("legal.appointment_booking_cancellations")}>
              <ul className="space-y-1.5 ml-1">
                <Bullet>{pt("legal.appointments_are_subject_to_the_availability_of_the_doctor_and_clinic")}</Bullet>
                <Bullet>{pt("legal.you_are_responsible_for_attending_your_booked_appointment_at_the_scheduled_time")}</Bullet>
                <Bullet>{pt("legal.online_consultations_will_be_initiated_via_the_platform_s_video_system_you_must_ensure_a_stable_inte")}</Bullet>
                <Bullet>{pt("legal.repeated_no_shows_may_result_in_temporary_suspension_of_booking_privileges")}</Bullet>
                <Bullet>{pt("legal.susruta_hospital_reserves_the_right_to_cancel_or_reschedule_appointments_due_to_unforeseen_circumsta")}</Bullet>
              </ul>
            </Section>

            <Section num={5} title={pt("legal.user_responsibilities")}>
              <p>{pt("legal.as_a_user_of_this_portal_you_agree_to")}</p>
              <ul className="space-y-1.5 ml-1 mt-2">
                <Bullet>{pt("legal.provide_accurate_complete_and_up_to_date_medical_and_personal_information")}</Bullet>
                <Bullet>{pt("legal.not_share_your_account_credentials_with_any_other_person")}</Bullet>
                <Bullet>{pt("legal.not_upload_inappropriate_false_or_misleading_medical_documents")}</Bullet>
                <Bullet>{pt("legal.use_the_portal_solely_for_legitimate_healthcare_consultation_purposes")}</Bullet>
                <Bullet>{pt("legal.not_attempt_to_interfere_with_hack_or_disrupt_any_aspect_of_the_portal")}</Bullet>
                <Bullet>{pt("legal.comply_with_all_applicable_local_national_and_international_laws")}</Bullet>
              </ul>
            </Section>

            <Section num={6} title={pt("legal.medical_advice_disclaimer")}>
              <p>{pt("legal.all_guidance_provided_through_this_portal_is_based_on_ayurvedic_principles_and_the_professional_opin")}</p>
              <ul className="space-y-1.5 ml-1 mt-2">
                <Bullet>{pt("legal.consultations_through_this_portal_do_not_replace_in_person_emergency_medical_care")}</Bullet>
                <Bullet>{pt("legal.in_case_of_a_medical_emergency_please_contact_local_emergency_services_immediately")}</Bullet>
                <Bullet>{pt("legal.the_doctor_s_recommendations_are_advisory_and_based_on_information_you_provide_incomplete_or_inaccur")}</Bullet>
                <Bullet>{pt("legal.no_guarantee_of_specific_health_outcomes_is_provided_or_implied")}</Bullet>
              </ul>
            </Section>

            <Section num={7} title={pt("legal.payments_fees")}>
              <ul className="space-y-1.5 ml-1">
                <Bullet>{pt("legal.consultation_fees_if_applicable_will_be_communicated_at_the_time_of_booking_or_during_the_consultati")}</Bullet>
                <Bullet>{pt("legal.payments_are_processed_securely_and_receipts_will_be_provided_where_applicable")}</Bullet>
                <Bullet>{pt("legal.refund_policies_if_any_will_be_communicated_on_a_case_by_case_basis_by_the_clinic_administration")}</Bullet>
              </ul>
            </Section>

            <Section num={8} title={pt("legal.intellectual_property")}>
              <p>{pt("legal.all_content_on_this_portal_including_text_graphics_logos_and_software_is_the_property_of_susruta_hos")}</p>
              <p>{pt("legal.you_may_not_reproduce_copy_distribute_or_otherwise_exploit_any_content_without_prior_written_permiss")}</p>
            </Section>

            <Section num={9} title={pt("legal.termination_of_access")}>
              <p>{pt("legal.we_reserve_the_right_to_suspend_or_terminate_your_account_and_access_to_the_portal_at_our_sole_discr")}</p>
              <ul className="space-y-1.5 ml-1 mt-2">
                <Bullet>{pt("legal.you_violate_any_of_these_terms_and_conditions")}</Bullet>
                <Bullet>{pt("legal.you_provide_false_or_misleading_information")}</Bullet>
                <Bullet>{pt("legal.your_conduct_is_deemed_inappropriate_abusive_or_harmful")}</Bullet>
                <Bullet>{pt("legal.there_is_reasonable_suspicion_of_fraudulent_activity")}</Bullet>
              </ul>
            </Section>

            <Section num={10} title={pt("legal.limitation_of_liability")}>
              <p>{pt("legal.to_the_fullest_extent_permitted_by_law_susruta_hospital_and_its_personnel_shall_not_be_liable_for")}</p>
              <ul className="space-y-1.5 ml-1 mt-2">
                <Bullet>{pt("legal.any_indirect_incidental_or_consequential_damages_arising_from_use_of_the_portal")}</Bullet>
                <Bullet>{pt("legal.loss_or_corruption_of_data")}</Bullet>
                <Bullet>{pt("legal.technical_failures_downtime_or_service_interruptions")}</Bullet>
                <Bullet>{pt("legal.outcomes_resulting_from_incomplete_inaccurate_or_misleading_information_provided_by_the_user")}</Bullet>
              </ul>
            </Section>

            <Section num={11} title={pt("legal.governing_law")}>
              <p>{pt("legal.these_terms_shall_be_governed_by_and_construed_in_accordance_with_the_laws_of")}{" "}<strong>{pt("legal.india")}</strong>{pt("legal.any_disputes_arising_out_of_or_in_connection_with_these_terms_shall_be_subject_to_the_exclusive_juri")}</p>
            </Section>

            <Section num={12} title={pt("legal.changes_to_terms")}>
              <p>{pt("legal.we_reserve_the_right_to_update_these_terms_at_any_time_material_changes_will_be_communicated_via_the")}</p>
            </Section>

            <Section num={13} title={pt("contact.label")}>
              <p>{pt("legal.if_you_have_questions_about_these_terms_please_contact")}</p>
              <div className="mt-3 bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-[16px] md:text-[18px]">
                <p className="font-semibold text-gray-900">{pt("hospital.name")}</p>
                <p className="text-gray-600">{pt("public.119_ramulavari_north_mada_street_tirupati_517_507")}</p>
                <p className="text-gray-600">{pt("legal.andhra_pradesh_india")}</p>
                <a href="mailto:noreply@susrutahospital.com" className="text-[#1a3d2b] font-medium hover:underline">
                  noreply@susrutahospital.com
                </a>
              </div>
            </Section>

          </div>

          <div className="mt-12 pt-6 border-t border-gray-200 text-center">
            <p className="text-[14px] md:text-[16px] text-gray-400">{pt("legal.susruta_hospital_tirupati_2025_all_rights_reserved")}</p>
          </div>
        </motion.div>
      </div>
    </div>
  );
}