import { useToast } from "@/hooks/use-toast"
import { isPatientInterface, patientText, usePatientLanguage } from '@/lib/patient-i18n';
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from "@/components/ui/toast"

export function Toaster() {
  usePatientLanguage();
  const { toasts } = useToast()

  return (
    <ToastProvider label={patientText('Notifications')}>
      {toasts.map(function ({ id, title, description, action, ...props }) {
        return (
          <Toast key={id} {...props}>
            <div className="grid gap-1">
              {title && <ToastTitle>{typeof title === 'string' ? patientText(title) : title}</ToastTitle>}
              {description && (
                <ToastDescription>{typeof description === 'string' ? patientText(description) : description}</ToastDescription>
              )}
            </div>
            {action}
            <ToastClose aria-label={isPatientInterface() ? patientText('Close') : undefined} />
          </Toast>
        )
      })}
      <ToastViewport />
    </ToastProvider>
  )
}
