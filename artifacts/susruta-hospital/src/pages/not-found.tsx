import { pt, usePatientLanguage } from "@/lib/patient-i18n";
import { useEffect } from "react";
import { useLocation } from "wouter";
import { ArrowLeft } from "lucide-react";

const STATIC_PAGE_PREFIXES = ["/treatments/", "/conditions/"];

function isStaticPagePath(pathname: string) {
  return STATIC_PAGE_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function getFallbackPortalPath(pathname: string): string {
  if (pathname.startsWith("/admin")) return "/admin";
  if (pathname.startsWith("/inhouseadmin")) return "/inhouseadmin";
  if (pathname.startsWith("/doctor")) return "/doctor";
  if (pathname.startsWith("/portal")) return "/portal";
  if (pathname.startsWith("/pharmacy")) return "/pharmacy";
  return "/";
}

export default function NotFound() {
  usePatientLanguage();
  const [, setLocation] = useLocation();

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

  const handleGoBack = () => {
    const fallback = getFallbackPortalPath(pathname);
    const hasSameOriginReferrer =
      typeof document !== "undefined" &&
      document.referrer &&
      document.referrer.startsWith(window.location.origin);

    if (window.history.length > 1 && (hasSameOriginReferrer || window.history.state !== null)) {
      window.history.back();
      return;
    }

    setLocation(fallback);
  };

  return (
    <div className="relative min-h-screen w-full overflow-hidden bg-[#F7F4EC] flex items-center justify-center px-4 py-12 select-none">
      <style>{`
        @keyframes ecg-trace {
          0% {
            stroke-dashoffset: 260;
            opacity: 0.35;
          }
          15% {
            opacity: 1;
          }
          75% {
            stroke-dashoffset: 0;
            opacity: 1;
          }
          100% {
            stroke-dashoffset: -260;
            opacity: 0.35;
          }
        }
        @keyframes pulse-ring {
          0%, 100% {
            transform: scale(1);
            opacity: 0.45;
          }
          50% {
            transform: scale(1.06);
            opacity: 0.8;
          }
        }
        @keyframes float-plus {
          0%, 100% {
            transform: translateY(0px) rotate(0deg);
          }
          50% {
            transform: translateY(-6px) rotate(12deg);
          }
        }
        .animate-ecg-trace {
          stroke-dasharray: 260;
          stroke-dashoffset: 260;
          animation: ecg-trace 2.6s cubic-bezier(0.4, 0, 0.2, 1) infinite;
        }
        .animate-pulse-ring {
          animation: pulse-ring 2.6s ease-in-out infinite;
        }
        .animate-float-plus {
          animation: float-plus 5s ease-in-out infinite;
        }
      `}</style>

      {/* Soft blurred decorative circular gradients */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-28 -left-24 h-80 w-80 rounded-full bg-[#F5C2AF]/40 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-28 -right-24 h-96 w-96 rounded-full bg-[#A7E7C9]/35 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-1/3 right-1/4 h-56 w-56 rounded-full bg-[#FDE4D8]/45 blur-3xl"
      />

      {/* Decorative plus signs */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-16 left-[14%] text-[#D95B2F]/30 text-xl font-bold animate-float-plus"
      >
        +
      </span>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-28 right-[16%] text-[#1B3227]/20 text-2xl font-bold animate-float-plus"
        style={{ animationDelay: "1.2s" }}
      >
        +
      </span>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute bottom-24 left-[18%] text-[#1B3227]/20 text-lg font-bold animate-float-plus"
        style={{ animationDelay: "2.1s" }}
      >
        +
      </span>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute bottom-20 right-[18%] text-[#D95B2F]/30 text-xl font-bold animate-float-plus"
        style={{ animationDelay: "0.7s" }}
      >
        +
      </span>

      {/* Centered 404 Content */}
      <main className="relative z-10 w-full max-w-lg text-center flex flex-col items-center">
        {/* Small orange ERROR 404 badge */}
        <div className="inline-flex items-center gap-1.5 rounded-full border border-[#F3CDBB] bg-[#FDF2EE] px-3.5 py-1 text-[11px] font-bold tracking-[0.14em] uppercase text-[#D95B2F] mb-6 shadow-xs">
          <span className="h-1.5 w-1.5 rounded-full bg-[#D95B2F]" />
          {pt("not_found.error_badge")}
        </div>

        {/* Large centered 404 with animated ECG circle replacing middle 0 */}
        <div
          className="flex items-center justify-center gap-3 sm:gap-5 mb-5"
          aria-label="404"
        >
          <span
            className="text-[76px] sm:text-[108px] md:text-[124px] leading-none font-bold text-[#1B3227] tracking-tight"
            style={{ fontFamily: "'DM Serif Display', Georgia, serif" }}
          >
            4
          </span>

          {/* Circular medical ECG / heartbeat illustration */}
          <div className="relative flex items-center justify-center w-[82px] h-[82px] sm:w-[112px] sm:h-[112px] md:w-[126px] md:h-[126px] rounded-full bg-white border-[5px] sm:border-[7px] border-[#1B3227] shadow-lg shadow-[#1B3227]/10">
            <div
              aria-hidden="true"
              className="absolute -inset-2 rounded-full border border-[#D95B2F]/30 animate-pulse-ring"
            />
            <svg
              viewBox="0 0 120 120"
              className="w-full h-full p-2.5"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              {/* Subtle baseline */}
              <line
                x1="10"
                y1="62"
                x2="110"
                y2="62"
                stroke="#1B3227"
                strokeOpacity="0.1"
                strokeWidth="2"
                strokeLinecap="round"
              />
              {/* Animated ECG heartbeat trace */}
              <path
                d="M10 62 H34 L42 48 L50 76 L60 28 L70 86 L79 56 L86 62 H110"
                stroke="#D95B2F"
                strokeWidth="4.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="animate-ecg-trace"
              />
            </svg>
          </div>

          <span
            className="text-[76px] sm:text-[108px] md:text-[124px] leading-none font-bold text-[#1B3227] tracking-tight"
            style={{ fontFamily: "'DM Serif Display', Georgia, serif" }}
          >
            4
          </span>
        </div>

        {/* Heading */}
        <h1
          className="text-2xl sm:text-3xl md:text-[34px] font-bold text-[#1B3227] tracking-tight mb-2.5"
          style={{ fontFamily: "'DM Serif Display', Georgia, serif" }}
        >
          {pt("not_found.title")}
        </h1>

        {/* Subtitle */}
        <p className="text-sm sm:text-base text-[#5A6B61] max-w-md leading-relaxed mb-8">
          {pt("not_found.description")}
        </p>

        {/* Orange rounded Go back button */}
        <button
          type="button"
          onClick={handleGoBack}
          className="inline-flex items-center gap-2 rounded-full bg-[#D95B2F] hover:bg-[#c24d24] active:scale-[0.98] text-white text-sm sm:text-base font-semibold px-6 py-3 shadow-md shadow-[#D95B2F]/25 transition-all cursor-pointer"
        >
          <ArrowLeft size={18} strokeWidth={2.2} />
          <span>{pt("not_found.go_back")}</span>
        </button>
      </main>
    </div>
  );
}
