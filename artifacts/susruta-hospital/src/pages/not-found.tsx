import { pt, usePatientLanguage } from "@/lib/patient-i18n";
import { useEffect } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { AlertCircle } from "lucide-react";

const STATIC_PAGE_PREFIXES = ["/treatments/", "/conditions/"];

function isStaticPagePath(pathname: string) {
  return STATIC_PAGE_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export default function NotFound() {
  usePatientLanguage();
  useEffect(() => {
    const pathname = window.location.pathname;
    if (isStaticPagePath(pathname)) {
      const target = pathname.endsWith("/")
        ? pathname + "index.html"
        : pathname + "/index.html";
      window.location.replace(target);
    }
  }, []);

  const pathname = typeof window !== "undefined" ? window.location.pathname : "";
  if (isStaticPagePath(pathname)) {
    return null;
  }

  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-gray-50">
      <Card className="w-full max-w-md mx-4">
        <CardContent className="pt-6">
          <div className="flex mb-4 gap-2">
            <AlertCircle className="h-8 w-8 text-red-500" />
            <h1 className="text-2xl font-bold text-gray-900">{pt("public.404_page_not_found")}</h1>
          </div>

          <p className="mt-4 text-sm text-gray-600">{pt("public.did_you_forget_to_add_the_page_to_the_router")}</p>
        </CardContent>
      </Card>
    </div>
  );
}
