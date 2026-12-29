import { pt, usePatientLanguage } from '@/lib/patient-i18n';
import React from "react";
import { motion } from "framer-motion";
import { Lock, ArrowLeft } from "lucide-react";
import logoImg from "@assets/logo_1773840200056.png";

const Section = ({
  num,
  title,
  children,
}: {
  num: number;
  title: string;
  children: React.ReactNode;
}) => (
  <section>
    <h2 className="!text-[20px] font-bold text-[#0A2B21] mb-3 flex items-center gap-2">
      <span className="w-7 h-7 rounded-full bg-[#D95B2F] text-white text-[16px] md:text-[18px] font-bold flex items-center justify-center shrink-0">
        {num}
      </span>
      {title}
    </h2>

    <div className="text-[16px] md:text-[18px] text-gray-700 leading-relaxed space-y-2">
      {children}
    </div>
  </section>
);

const Bullet = ({ children }: { children: React.ReactNode }) => (
  <li className="flex items-start gap-2">
    <span className="text-[#1a3d2b] mt-1 shrink-0">•</span>
    <span>{children}</span>
  </li>
);

export default function PrivacyPolicy() {
  usePatientLanguage();
  return (
    <div className="min-h-screen bg-gradient-to-br from-green-50/40 via-white to-green-50/20">

      {/* Header */}
      <div className="bg-[#FFFFFF] text-[#0A2B21]">
        <div className="w-full mx-auto px-[5%] py-5 flex flex-col md:flex-row items-center justify-between gap-3">

          <img
            src={logoImg}
            alt={pt("hospital.name")}
            className="h-8 w-auto object-contain"
          />

          <a
            href="/portal"
            className="flex items-center gap-2 text-[#D95B2F] hover:underline text-[16px] md:text-[18px] hover:text-[#D95B2F] transition-colors"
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
              <Lock size={22} className="text-[#D95B2F]" />
            </div>

            <div>
              <h1 className="text-[22px] md:text-[24px] font-bold text-[#0A2B21]">{pt("auth.privacy_policy")}</h1>

              <p className="text-[16px] md:text-[18px] text-gray-500 mt-0.5">{pt("legal.susruta_hospital_patient_portal_last_updated_january_2025")}</p>
            </div>

          </div>

          {/* Intro */}
          <div className="bg-green-50 border border-green-200 rounded-2xl px-5 py-4 mb-8 text-[16px] md:text-[18px] text-green-800">{pt("legal.at_susruta_hospital_your_privacy_is_our_priority_this_privacy_policy_explains_how_we_collect_use_and")}</div>

          <div className="space-y-8">

            {/* Section 1 */}
            <Section num={1} title={pt("legal.who_we_are")}>
              <p>
                <strong>{pt("hospital.name")}</strong>{" "}{pt("legal.is_an_ayurvedic_healthcare_institution_operated_under_the_guidance_of_dr_p_murali_krishna_located_at")}</p>
            </Section>

            {/* Section 2 */}
            <Section num={2} title={pt("legal.information_we_collect")}>
              <p>
                <strong>{pt("legal.personal_information")}</strong>
              </p>

              <ul className="space-y-1.5 ml-1 mt-1">
                <Bullet>{pt("legal.full_name_email_address_and_phone_number")}</Bullet>
                <Bullet>{pt("legal.country_of_residence")}</Bullet>
                <Bullet>{pt("legal.account_credentials_password_stored_in_encrypted_form")}</Bullet>
              </ul>

              <p className="mt-3">
                <strong>{pt("legal.medical_information")}</strong>
              </p>

              <ul className="space-y-1.5 ml-1 mt-1">
                <Bullet>{pt("legal.medical_history_and_health_conditions_you_disclose_during_consultation")}</Bullet>
                <Bullet>{pt("legal.documents_and_reports_you_upload_lab_reports_scans_prescriptions")}</Bullet>
                <Bullet>{pt("legal.consultation_notes_and_prescriptions_issued_by_the_doctor")}</Bullet>
                <Bullet>{pt("legal.appointment_history_and_booking_records")}</Bullet>
              </ul>

              <p className="mt-3">
                <strong>{pt("legal.technical_information")}</strong>
              </p>

              <ul className="space-y-1.5 ml-1 mt-1">
                <Bullet>{pt("legal.ip_address_and_browser_device_information_for_security_and_fraud_prevention")}</Bullet>
                <Bullet>{pt("legal.session_tokens_stored_as_secure_http_only_cookies")}</Bullet>
                <Bullet>{pt("legal.usage_data_such_as_pages_visited_and_actions_performed_within_the_portal")}</Bullet>
              </ul>
            </Section>

            {/* Section 3 */}
            <Section num={3} title={pt("legal.how_we_use_your_information")}>
              <p>{pt("legal.we_use_your_information_exclusively_for")}</p>

              <ul className="space-y-1.5 ml-1 mt-2">
                <Bullet>{pt("legal.providing_ayurvedic_medical_consultation_and_advisory_services")}</Bullet>
                <Bullet>{pt("legal.managing_your_appointments_and_sending_appointment_related_notifications")}</Bullet>
                <Bullet>{pt("legal.sending_account_verification_and_security_emails")}</Bullet>
                <Bullet>{pt("legal.maintaining_your_consultation_and_prescription_records")}</Bullet>
                <Bullet>{pt("legal.improving_the_portal_s_functionality_and_user_experience")}</Bullet>
                <Bullet>{pt("legal.complying_with_applicable_legal_and_regulatory_obligations")}</Bullet>
              </ul>

              <p className="mt-3 font-medium text-gray-800">{pt("legal.we_do_not_use_your_data_for_advertising_profiling_or_any_commercial_purpose_beyond_your_healthcare")}</p>
            </Section>

            {/* Section 4 */}
            <Section num={4} title={pt("legal.legal_basis_for_processing")}>
              <p>{pt("legal.we_process_your_data_under_the_following_legal_bases")}</p>

              <ul className="space-y-1.5 ml-1 mt-2">
                <Bullet>
                  <strong>{pt("legal.consent")}</strong>{" "}{pt("legal.you_provide_explicit_consent_by_registering_and_using_the_portal")}</Bullet>
                <Bullet>
                  <strong>{pt("legal.contract")}</strong>{" "}{pt("legal.processing_is_necessary_to_fulfil_the_consultation_services_you_request")}</Bullet>
                <Bullet>
                  <strong>{pt("legal.legitimate_interests")}</strong>{" "}{pt("legal.security_fraud_prevention_and_portal_improvement")}</Bullet>
                <Bullet>
                  <strong>{pt("legal.legal_obligation")}</strong>{" "}{pt("legal.where_required_by_applicable_law")}</Bullet>
              </ul>
            </Section>

            {/* Section 5 */}
            <Section num={5} title={pt("legal.data_sharing_third_parties")}>
              <p>{pt("legal.we_do_not_sell_rent_or_trade_your_personal_or_medical_data_we_may_share_data_with")}</p>

              <ul className="space-y-1.5 ml-1 mt-2">
                <Bullet>
                  <strong>{pt("legal.authorised_clinical_staff")}</strong>{" "}{pt("legal.directly_involved_in_your_care_e_g_administrative_coordinators_supporting_the_doctor")}</Bullet>
                <Bullet>
                  <strong>{pt("legal.cloud_infrastructure_providers")}</strong>{" "}{pt("legal.for_secure_data_storage_under_strict_data_processing_agreements")}</Bullet>
                <Bullet>
                  <strong>{pt("legal.email_service_providers")}</strong>{" "}{pt("legal.for_sending_transactional_notifications_verification_appointment_confirmations")}</Bullet>
                <Bullet>
                  <strong>{pt("legal.law_enforcement_or_regulatory_bodies")}</strong>{" "}{pt("legal.where_legally_required")}</Bullet>
              </ul>

              <p className="mt-3">{pt("legal.all_third_party_providers_are_vetted_and_contractually_obligated_to_maintain_confidentiality_and_sec")}</p>
            </Section>

            {/* Section 6 */}
            <Section num={6} title={pt("legal.international_data_transfers")}>
              <p>{pt("legal.as_this_portal_is_accessible_globally_your_data_may_be_stored_on_servers_or_accessed_by_authorised_p")}</p>
            </Section>

            {/* Section 7 */}
            <Section num={7} title={pt("legal.data_retention")}>
              <ul className="space-y-1.5 ml-1">
                <Bullet>{pt("legal.your_account_data_is_retained_for_the_duration_of_your_account_s_existence_and_up_to_5_years_after_y")}</Bullet>
                <Bullet>{pt("legal.medical_records_are_retained_as_required_by_applicable_medical_record_keeping_regulations")}</Bullet>
                <Bullet>{pt("legal.you_may_request_deletion_of_your_account_and_associated_data_see_section_9_your_rights")}</Bullet>
              </ul>
            </Section>

            {/* Section 8 */}
            <Section num={8} title={pt("legal.data_security")}>
              <p>{pt("legal.we_implement_industry_standard_security_measures_including")}</p>

              <ul className="space-y-1.5 ml-1 mt-2">
                <Bullet>{pt("legal.https_encryption_for_all_data_transmission")}</Bullet>
                <Bullet>{pt("legal.bcrypt_hashing_for_all_stored_passwords")}</Bullet>
                <Bullet>{pt("legal.http_only_secure_session_cookies_to_prevent_cross_site_scripting_attacks")}</Bullet>
                <Bullet>{pt("legal.role_based_access_controls_ensuring_only_authorised_personnel_access_medical_data")}</Bullet>
                <Bullet>{pt("legal.regular_security_reviews_and_updates")}</Bullet>
              </ul>

              <p className="mt-3">{pt("legal.no_system_is_100_secure_we_encourage_you_to_use_a_strong_unique_password_and_to_log_out_after_each_s")}</p>
            </Section>

            {/* Section 9 */}
            <Section num={9} title={pt("legal.your_rights")}>
              <p>{pt("legal.depending_on_your_location_you_may_have_the_following_rights_regarding_your_personal_data")}</p>

              <ul className="space-y-1.5 ml-1 mt-2">
                <Bullet>
                  <strong>{pt("legal.right_to_access")}</strong>{" "}{pt("legal.request_a_copy_of_the_personal_data_we_hold_about_you")}</Bullet>
                <Bullet>
                  <strong>{pt("legal.right_to_rectification")}</strong>{" "}{pt("legal.request_correction_of_inaccurate_or_incomplete_data")}</Bullet>
                <Bullet>
                  <strong>{pt("legal.right_to_erasure")}</strong>{" "}{pt("legal.request_deletion_of_your_personal_data_subject_to_legal_obligations")}</Bullet>
                <Bullet>
                  <strong>{pt("legal.right_to_restriction")}</strong>{" "}{pt("legal.request_that_we_limit_how_we_process_your_data")}</Bullet>
                <Bullet>
                  <strong>{pt("legal.right_to_data_portability")}</strong>{" "}{pt("legal.request_your_data_in_a_structured_machine_readable_format")}</Bullet>
                <Bullet>
                  <strong>{pt("legal.right_to_withdraw_consent")}</strong>{" "}{pt("legal.withdraw_your_consent_at_any_time_this_may_affect_your_ability_to_use_the_portal")}</Bullet>
              </ul>

              <p className="mt-3">{pt("legal.to_exercise_any_of_these_rights_please_contact_us_at")}{" "}
                <a
                  href="mailto:noreply@susrutahospital.com"
                  className="text-[#1a3d2b] font-medium hover:underline"
                >
                  noreply@susrutahospital.com
                </a>{pt("legal.we_will_respond_within_30_days")}</p>
            </Section>

            {/* Section 10 */}
            <Section num={10} title={pt("legal.cookies_session_tokens")}>
              <p>{pt("legal.this_portal_uses")}{" "}<strong>{pt("legal.http_only_cookies")}</strong>{" "}{pt("legal.to_manage_your_authenticated_session_these_cookies")}</p>

              <ul className="space-y-1.5 ml-1 mt-2">
                <Bullet>{pt("legal.are_strictly_necessary_for_the_portal_to_function")}</Bullet>
                <Bullet>{pt("legal.do_not_track_your_browsing_activity_outside_this_portal")}</Bullet>
                <Bullet>{pt("legal.expire_automatically_after_30_days_of_inactivity")}</Bullet>
              </ul>

              <p className="mt-2">{pt("legal.we_do_not_use_advertising_cookies_tracking_pixels_or_third_party_analytics_cookies")}</p>
            </Section>

            {/* Section 11 */}
            <Section num={11} title={pt("legal.children_s_privacy")}>
              <p>{pt("legal.this_portal_is_not_intended_for_children_under_18_years_of_age_minors_may_only_use_the_portal_when_r")}</p>
            </Section>

            {/* Section 12 */}
            <Section num={12} title={pt("legal.changes_to_this_policy")}>
              <p>{pt("legal.we_may_update_this_privacy_policy_periodically_when_we_do_we_will_revise_the_last_updated_date_at_th")}</p>
            </Section>

            {/* Section 13 */}
            <Section num={13} title={pt("legal.contact_complaints")}>
              <p>{pt("legal.for_privacy_related_questions_or_to_make_a_complaint_contact_our_data_protection_contact")}</p>

              <div className="mt-3 bg-gray-50 border border-gray-200 rounded-xl px-4 py-3">
                <p className="font-semibold text-gray-900">{pt("legal.susruta_hospital_data_privacy")}</p>

                <p className="text-gray-600">{pt("public.119_ramulavari_north_mada_street_tirupati_517_507")}</p>

                <p className="text-gray-600">{pt("legal.andhra_pradesh_india")}</p>

                <a
                  href="mailto:noreply@susrutahospital.com"
                  className="text-[#1a3d2b] font-medium hover:underline"
                >
                  noreply@susrutahospital.com
                </a>
              </div>

              <p className="mt-3">{pt("legal.if_you_are_unsatisfied_with_our_response_you_have_the_right_to_lodge_a_complaint_with_the_relevant_d")}</p>
            </Section>

          </div>

          {/* Footer */}
          <div className="mt-12 pt-6 border-t border-gray-200 text-center">
            <p className="text-[14px] md:text-[16px] text-gray-400">{pt("legal.susruta_hospital_tirupati_2025_all_rights_reserved")}</p>
          </div>

        </motion.div>
      </div>
    </div>
  );
}