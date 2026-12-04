import React from "react";
import { InHouseAdminLayout } from "@/components/inhouseadmin/InHouseAdminLayout";
import { OfflineRegisterContent } from "@/pages/admin/offline-register";

export default function InHouseAdminOfflineRegister() {
  return (
    <InHouseAdminLayout>
      <OfflineRegisterContent
        portal="inhouse"
        backHref="/inhouseadmin/dashboard"
        backLabel="Back to Appointments"
      />
    </InHouseAdminLayout>
  );
}
