import { Suspense, lazy, useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { I18nProvider, useI18n } from "@/contexts/I18nContext";
import { AuthProvider } from "@/contexts/AuthContext";
import { BranchProvider } from "@/contexts/BranchContext";
import { TenantBrandingProvider } from "@/contexts/TenantBrandingContext";
import ProtectedRoute from "@/components/ProtectedRoute";
import { PermissionRoute } from "@/components/PermissionRoute";
import { attachGlobalRefreshListeners } from "@/lib/dataSync";
import { ErrorBoundary } from "@/components/ErrorBoundary";

const NotFound = lazy(() => import("./pages/NotFound.tsx"));
const LandingPage = lazy(() => import("./pages/Index.tsx"));
const AppShell = lazy(() => import("@/components/layout/AppShell"));
const PlatformShell = lazy(() => import("@/components/layout/PlatformShell"));
const AuthPage = lazy(() => import("@/pages/auth/Auth"));
const AuthCallback = lazy(() => import("@/pages/auth/AuthCallback"));
const ResetPassword = lazy(() => import("@/pages/auth/ResetPassword"));
const Pricing = lazy(() => import("@/pages/pricing/Pricing"));
const PublicBooking = lazy(() => import("@/pages/booking/PublicBooking"));
const PatientPortal = lazy(() => import("@/pages/patientPortal/PatientPortal"));
const PatientPortalLogin = lazy(() => import("@/pages/patientPortal/PatientPortalLogin"));
const ReferrerPortal = lazy(() => import("@/pages/referrerPortal/ReferrerPortal"));
const ReferringDoctorsPage = lazy(() => import("@/pages/referrerPortal/ReferringDoctorsPage"));
const SelfCheckin = lazy(() => import("@/pages/checkin/SelfCheckin"));
const RequestTrial = lazy(() => import("@/pages/subscription/RequestTrial"));
const Trust = lazy(() => import("@/pages/Trust"));
const PrivacyPolicy = lazy(() => import("@/pages/PrivacyPolicy"));
const TermsOfService = lazy(() => import("@/pages/TermsOfService"));
const DataDeletion = lazy(() => import("@/pages/DataDeletion"));
const Dashboard = lazy(() => import("@/pages/dashboard/Dashboard"));
const PatientsPage = lazy(() => import("@/pages/patients/Patients"));
const LeadsPage = lazy(() => import("@/pages/leads/Leads"));
const StaffInboxPage = lazy(() => import("@/pages/inbox/StaffInbox"));
const LeadDetailPage = lazy(() => import("@/pages/leads/LeadDetail"));
const LeadAnalyticsPage = lazy(() => import("@/pages/leads/LeadAnalytics"));
const PatientProfile = lazy(() => import("@/pages/patients/PatientProfile"));
const CalendarPage = lazy(() => import("@/pages/calendar/CalendarPage"));
const QueuePage = lazy(() => import("@/pages/queue/Queue"));
const QueueAuditPage = lazy(() => import("@/pages/queue/QueueAudit"));
const QueueSelfAuditPage = lazy(() => import("@/pages/queue/QueueSelfAudit"));
const AppointmentDetailPage = lazy(() => import("@/pages/appointments/AppointmentDetail"));
const PendingBookingsPage = lazy(() => import("@/pages/appointments/PendingBookings"));
const Invoices = lazy(() => import("@/pages/invoices/Invoices"));
const InvoiceDetail = lazy(() => import("@/pages/invoices/InvoiceDetail"));
const OutstandingDebts = lazy(() => import("@/pages/invoices/OutstandingDebts"));
const Payments = lazy(() => import("@/pages/payments/Payments"));
const SessionPackagesPage = lazy(() => import("@/pages/sessionPackages/SessionPackagesPage"));
const NutritionLibraryPage = lazy(() => import("@/pages/nutrition/NutritionLibraryPage"));
const ReportDesignerPage = lazy(() => import("@/pages/reportDesigner/ReportDesignerPage"));
const Treasury = lazy(() => import("@/pages/treasury/Treasury"));
const TreasuryDailyClose = lazy(() => import("@/pages/treasury/DailyClose"));
const TreasuryShift = lazy(() => import("@/pages/treasury/Shift"));
const Expenses = lazy(() => import("@/pages/expenses/Expenses"));
const ExpenseSelfAudit = lazy(() => import("@/pages/expenses/ExpenseSelfAudit"));
const PhysioCases = lazy(() => import("@/pages/physio/PhysioCases"));
const PhysioCaseDetail = lazy(() => import("@/pages/physio/PhysioCaseDetail"));
const PhysioDashboard = lazy(() => import("@/pages/physio/PhysioDashboard"));
const PhysioReports = lazy(() => import("@/pages/physio/PhysioReports"));
const PhysioFollowups = lazy(() => import("@/pages/physio/PhysioFollowups"));
const Products = lazy(() => import("@/pages/inventory/Products"));
const ProductDetail = lazy(() => import("@/pages/inventory/ProductDetail"));
const Categories = lazy(() => import("@/pages/inventory/Categories"));
const Suppliers = lazy(() => import("@/pages/inventory/Suppliers"));
const StockOverview = lazy(() => import("@/pages/inventory/StockOverview"));
const PurchaseOrders = lazy(() => import("@/pages/inventory/PurchaseOrders"));
const PurchaseOrderDetail = lazy(() => import("@/pages/inventory/PurchaseOrderDetail"));
const Alerts = lazy(() => import("@/pages/inventory/Alerts"));
const Specialties = lazy(() => import("@/pages/medical/Specialties"));
const Diagnoses = lazy(() => import("@/pages/medical/Diagnoses"));
const Medications = lazy(() => import("@/pages/medical/Medications"));
const ProceduresPage = lazy(() => import("@/pages/medical/Procedures"));
const MedicalRecords = lazy(() => import("@/pages/medical/MedicalRecords"));
const QuickConsult = lazy(() => import("@/pages/medical/QuickConsult"));
const MedicalRecordEditor = lazy(() => import("@/pages/medical/MedicalRecordEditor"));
const ConsultationDashboard = lazy(() => import("@/pages/medical/ConsultationDashboard"));
const Prescriptions = lazy(() => import("@/pages/medical/Prescriptions"));
const PrescriptionDetail = lazy(() => import("@/pages/medical/PrescriptionDetail"));
const DocumentsCenter = lazy(() => import("@/pages/medical/DocumentsCenter"));
const PatientDental = lazy(() => import("@/pages/patients/PatientDental"));
const Departments = lazy(() => import("@/pages/hr/Departments"));
const Positions = lazy(() => import("@/pages/hr/Positions"));
const Staff = lazy(() => import("@/pages/hr/Staff"));
const StaffDetail = lazy(() => import("@/pages/hr/StaffDetail"));
const Schedules = lazy(() => import("@/pages/hr/Schedules"));
const Attendance = lazy(() => import("@/pages/hr/Attendance"));
const Leaves = lazy(() => import("@/pages/hr/Leaves"));
const Payroll = lazy(() => import("@/pages/hr/Payroll"));
const PendingCommissions = lazy(() => import("@/pages/hr/PendingCommissions"));
const Performance = lazy(() => import("@/pages/hr/Performance"));
const TargetBonuses = lazy(() => import("@/pages/hr/TargetBonuses"));
const Coupons = lazy(() => import("@/pages/coupons/Coupons"));
const ReportsDashboard = lazy(() => import("@/pages/reports/ReportsDashboard"));
const FinancialReports = lazy(() => import("@/pages/reports/FinancialReports"));
const OperationalReports = lazy(() => import("@/pages/reports/OperationalReports"));
const MedicalReports = lazy(() => import("@/pages/reports/MedicalReports"));
const HRReports = lazy(() => import("@/pages/reports/HRReports"));
const InventoryReports = lazy(() => import("@/pages/reports/InventoryReports"));
const ScheduledReports = lazy(() => import("@/pages/reports/ScheduledReports"));
const DoctorCommissions = lazy(() => import("@/pages/reports/DoctorCommissions"));
const DoctorPerformance = lazy(() => import("@/pages/reports/DoctorPerformance"));
const GeneralSettings = lazy(() => import("@/pages/settings/GeneralSettings"));
const AppointmentSettings = lazy(() => import("@/pages/settings/AppointmentSettings"));
const InvoiceSettings = lazy(() => import("@/pages/settings/InvoiceSettings"));
const PaymentMethodsPage = lazy(() => import("@/pages/settings/PaymentMethods"));
const ServicesPage = lazy(() => import("@/pages/settings/Services"));
const InsuranceCompanies = lazy(() => import("@/pages/settings/InsuranceCompanies"));
const InsuranceContracts = lazy(() => import("@/pages/settings/InsuranceContracts"));
const NotificationSettings = lazy(() => import("@/pages/settings/NotificationSettings"));
const RemindersSettings = lazy(() => import("@/pages/settings/RemindersSettings"));
const AutomatedCommunication = lazy(() => import("@/pages/settings/AutomatedCommunication"));
const Templates = lazy(() => import("@/pages/settings/Templates"));
const Communication = lazy(() => import("@/pages/settings/Communication"));
const LanguagesPage = lazy(() => import("@/pages/settings/Languages"));
const RolePermissions = lazy(() => import("@/pages/settings/RolePermissions"));
const UserManagement = lazy(() => import("@/pages/settings/UserManagement"));
const BackupExport = lazy(() => import("@/pages/settings/BackupExport"));
const AuditLogs = lazy(() => import("@/pages/settings/AuditLogs"));
const SystemInfo = lazy(() => import("@/pages/settings/SystemInfo"));
const QAIdentities = lazy(() => import("@/pages/settings/QAIdentities"));
const AISettings = lazy(() => import("@/pages/settings/AISettings"));
const SystemSelfAudit = lazy(() => import("@/pages/system/SystemSelfAudit"));
const Branches = lazy(() => import("@/pages/branches/Branches"));
const BranchDashboard = lazy(() => import("@/pages/branches/BranchDashboard"));
const PlatformConsole = lazy(() => import("@/pages/platform/PlatformConsole"));
const Reminders = lazy(() => import("@/pages/reminders/Reminders"));
const ScheduledReminders = lazy(() => import("@/pages/reminders/ScheduledReminders"));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

function RouteLoader() {
  const { lang } = useI18n();
  return (
    <div className="min-h-dvh flex items-center justify-center bg-background" role="status" aria-live="polite">
      <div className="flex flex-col items-center gap-3 text-muted-foreground">
        <div className="size-10 rounded-full border-4 border-primary/20 border-t-primary animate-spin" aria-hidden="true" />
        <span className="text-sm">{lang === "ar" ? "جارٍ تحميل الصفحة…" : "Loading page…"}</span>
      </div>
    </div>
  );
}

function AppContent() {
  useEffect(() => attachGlobalRefreshListeners(), []);

  return (
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <Suspense fallback={<RouteLoader />}>
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/auth" element={<AuthPage />} />
            <Route path="/auth/callback" element={<AuthCallback />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/pricing" element={<Pricing />} />
            <Route path="/book" element={<PublicBooking />} />
            <Route path="/check-in" element={<SelfCheckin />} />
            <Route path="/request-trial" element={<RequestTrial />} />
            <Route path="/trust" element={<Trust />} />
            <Route path="/privacy-policy" element={<PrivacyPolicy />} />
            <Route path="/terms" element={<TermsOfService />} />
            <Route path="/data-deletion" element={<DataDeletion />} />
            <Route path="/patient-portal/login" element={<PatientPortalLogin />} />
            <Route path="/patient-portal" element={<PatientPortal />} />
            <Route path="/referrer-portal/login" element={<PatientPortalLogin variant="partners" />} />
            <Route path="/referrer-portal" element={<ReferrerPortal />} />
              <Route
                element={
                  <ProtectedRoute>
                    <PlatformShell />
                  </ProtectedRoute>
                }
              >
                <Route path="/platform" element={<PermissionRoute systemOwnerOnly><PlatformConsole /></PermissionRoute>} />
              </Route>
              <Route
                element={
                  <ProtectedRoute>
                    <AppShell />
                  </ProtectedRoute>
                }
              >
              <Route path="/workspace" element={<Dashboard />} />
              <Route path="/patients" element={<PermissionRoute><PatientsPage /></PermissionRoute>} />
              <Route path="/leads" element={<PermissionRoute><LeadsPage /></PermissionRoute>} />
              <Route path="/inbox" element={<PermissionRoute><StaffInboxPage /></PermissionRoute>} />
              <Route path="/leads/:id" element={<PermissionRoute><LeadDetailPage /></PermissionRoute>} />
              <Route path="/leads/analytics" element={<PermissionRoute><LeadAnalyticsPage /></PermissionRoute>} />
              <Route path="/patients/:id" element={<PermissionRoute><PatientProfile /></PermissionRoute>} />
              <Route path="/calendar" element={<PermissionRoute><CalendarPage /></PermissionRoute>} />
              <Route path="/queue" element={<PermissionRoute><QueuePage /></PermissionRoute>} />
              <Route path="/queue/audit" element={<PermissionRoute><QueueAuditPage /></PermissionRoute>} />
              <Route path="/queue/self-audit" element={<PermissionRoute adminOnly><QueueSelfAuditPage /></PermissionRoute>} />
              <Route path="/appointments/pending" element={<PermissionRoute><PendingBookingsPage /></PermissionRoute>} />
              <Route path="/appointments/:appointmentId" element={<PermissionRoute><AppointmentDetailPage /></PermissionRoute>} />
              <Route path="/invoices" element={<PermissionRoute><Invoices /></PermissionRoute>} />
              <Route path="/invoices/outstanding" element={<PermissionRoute><OutstandingDebts /></PermissionRoute>} />
              <Route path="/invoices/:id" element={<PermissionRoute><InvoiceDetail /></PermissionRoute>} />
              <Route path="/payments" element={<PermissionRoute><Payments /></PermissionRoute>} />
              <Route path="/session-packages" element={<PermissionRoute><SessionPackagesPage /></PermissionRoute>} />
              <Route path="/referring-doctors" element={<PermissionRoute><ReferringDoctorsPage /></PermissionRoute>} />
              <Route path="/nutrition" element={<PermissionRoute><NutritionLibraryPage /></PermissionRoute>} />
              <Route path="/report-designer" element={<PermissionRoute><ReportDesignerPage /></PermissionRoute>} />
              <Route path="/treasury" element={<PermissionRoute><Treasury /></PermissionRoute>} />
              <Route path="/treasury/shift" element={<PermissionRoute permission="treasury.shift.use"><TreasuryShift /></PermissionRoute>} />
              <Route path="/treasury/daily-close" element={<PermissionRoute><TreasuryDailyClose /></PermissionRoute>} />
              <Route path="/expenses" element={<PermissionRoute><Expenses /></PermissionRoute>} />
              <Route path="/expenses/self-audit" element={<PermissionRoute adminOnly><ExpenseSelfAudit /></PermissionRoute>} />
              <Route path="/physio" element={<PermissionRoute><PhysioCases /></PermissionRoute>} />
              <Route path="/physio/dashboard" element={<PermissionRoute><PhysioDashboard /></PermissionRoute>} />
              <Route path="/physio/reports" element={<PermissionRoute><PhysioReports /></PermissionRoute>} />
              <Route path="/physio/followups" element={<PermissionRoute><PhysioFollowups /></PermissionRoute>} />
              <Route path="/physio/:id" element={<PermissionRoute><PhysioCaseDetail /></PermissionRoute>} />
              <Route path="/coupons" element={<PermissionRoute><Coupons /></PermissionRoute>} />
              <Route path="/reminders" element={<PermissionRoute><Reminders /></PermissionRoute>} />
              <Route path="/reminders/scheduled" element={<PermissionRoute><Reminders /></PermissionRoute>}>
                <Route index element={<ScheduledReminders />} />
              </Route>
              <Route path="/inventory" element={<PermissionRoute><StockOverview /></PermissionRoute>} />
              <Route path="/inventory/stock" element={<PermissionRoute><StockOverview /></PermissionRoute>} />
              <Route path="/inventory/products" element={<PermissionRoute><Products /></PermissionRoute>} />
              <Route path="/inventory/products/:id" element={<PermissionRoute><ProductDetail /></PermissionRoute>} />
              <Route path="/inventory/categories" element={<PermissionRoute><Categories /></PermissionRoute>} />
              <Route path="/inventory/suppliers" element={<PermissionRoute><Suppliers /></PermissionRoute>} />
              <Route path="/inventory/purchase-orders" element={<PermissionRoute><PurchaseOrders /></PermissionRoute>} />
              <Route path="/inventory/purchase-orders/:id" element={<PermissionRoute><PurchaseOrderDetail /></PermissionRoute>} />
              <Route path="/inventory/alerts" element={<PermissionRoute><Alerts /></PermissionRoute>} />
              <Route path="/medical/records" element={<PermissionRoute><MedicalRecords /></PermissionRoute>} />
              <Route path="/medical/records/:id" element={<PermissionRoute><MedicalRecordEditor /></PermissionRoute>} />
              <Route path="/medical/consultation/:recordId" element={<PermissionRoute><ConsultationDashboard /></PermissionRoute>} />
              <Route path="/medical/quick-consult" element={<PermissionRoute><QuickConsult /></PermissionRoute>} />
              <Route path="/medical/prescriptions" element={<PermissionRoute><Prescriptions /></PermissionRoute>} />
              <Route path="/medical/prescriptions/:id" element={<PermissionRoute><PrescriptionDetail /></PermissionRoute>} />
              <Route path="/medical/documents" element={<PermissionRoute><DocumentsCenter /></PermissionRoute>} />
              <Route path="/patients/:id/dental" element={<PermissionRoute><PatientDental /></PermissionRoute>} />
              <Route path="/medical/specialties" element={<PermissionRoute><Specialties /></PermissionRoute>} />
              <Route path="/medical/diagnoses" element={<PermissionRoute><Diagnoses /></PermissionRoute>} />
              <Route path="/medical/medications" element={<PermissionRoute><Medications /></PermissionRoute>} />
              <Route path="/medical/procedures" element={<PermissionRoute><ProceduresPage /></PermissionRoute>} />
              <Route path="/hr/departments" element={<PermissionRoute><Departments /></PermissionRoute>} />
              <Route path="/hr/positions" element={<PermissionRoute><Positions /></PermissionRoute>} />
              <Route path="/hr/staff" element={<PermissionRoute><Staff /></PermissionRoute>} />
              <Route path="/hr/staff/:id" element={<PermissionRoute><StaffDetail /></PermissionRoute>} />
              <Route path="/hr/schedules" element={<PermissionRoute><Schedules /></PermissionRoute>} />
              <Route path="/hr/attendance" element={<PermissionRoute><Attendance /></PermissionRoute>} />
              <Route path="/hr/leaves" element={<PermissionRoute><Leaves /></PermissionRoute>} />
              <Route path="/hr/payroll" element={<PermissionRoute><Payroll /></PermissionRoute>} />
              <Route path="/hr/pending-commissions" element={<PermissionRoute><PendingCommissions /></PermissionRoute>} />
              <Route path="/hr/performance" element={<PermissionRoute><Performance /></PermissionRoute>} />
              <Route path="/hr/target-bonuses" element={<PermissionRoute><TargetBonuses /></PermissionRoute>} />
              <Route path="/reports" element={<PermissionRoute><ReportsDashboard /></PermissionRoute>} />
              <Route path="/reports/financial" element={<PermissionRoute><FinancialReports /></PermissionRoute>} />
              <Route path="/reports/operational" element={<PermissionRoute><OperationalReports /></PermissionRoute>} />
              <Route path="/reports/medical" element={<PermissionRoute><MedicalReports /></PermissionRoute>} />
              <Route path="/reports/hr" element={<PermissionRoute><HRReports /></PermissionRoute>} />
              <Route path="/reports/inventory" element={<PermissionRoute><InventoryReports /></PermissionRoute>} />
              <Route path="/reports/scheduled" element={<PermissionRoute><ScheduledReports /></PermissionRoute>} />
              <Route path="/reports/commissions" element={<PermissionRoute><DoctorCommissions /></PermissionRoute>} />
              <Route path="/reports/doctor-performance" element={<PermissionRoute><DoctorPerformance /></PermissionRoute>} />
              <Route path="/branches" element={<PermissionRoute adminOnly><Branches /></PermissionRoute>} />
              <Route path="/branches/dashboard" element={<PermissionRoute adminOnly><BranchDashboard /></PermissionRoute>} />
              <Route path="/settings/branches" element={<PermissionRoute adminOnly><Branches /></PermissionRoute>} />
              <Route path="/settings" element={<PermissionRoute adminOnly><GeneralSettings /></PermissionRoute>} />
              <Route path="/settings/general" element={<PermissionRoute adminOnly><GeneralSettings /></PermissionRoute>} />
              <Route path="/settings/appointments" element={<PermissionRoute adminOnly><AppointmentSettings /></PermissionRoute>} />
              <Route path="/settings/invoices" element={<PermissionRoute adminOnly><InvoiceSettings /></PermissionRoute>} />
              <Route path="/settings/payments" element={<PermissionRoute adminOnly><PaymentMethodsPage /></PermissionRoute>} />
              <Route path="/settings/services" element={<PermissionRoute adminOnly><ServicesPage /></PermissionRoute>} />
              <Route path="/settings/insurance" element={<PermissionRoute adminOnly><InsuranceCompanies /></PermissionRoute>} />
              <Route path="/settings/insurance-contracts" element={<PermissionRoute adminOnly><InsuranceContracts /></PermissionRoute>} />
              <Route path="/settings/communication" element={<PermissionRoute adminOnly><Communication /></PermissionRoute>} />
              {/* Backward-compatible redirects from the legacy 6 routes */}
              <Route path="/settings/notification-settings" element={<Navigate to="/settings/communication?tab=notifications" replace />} />
              <Route path="/settings/notifications" element={<Navigate to="/settings/communication?tab=notifications" replace />} />
              <Route path="/settings/reminders" element={<Navigate to="/settings/communication?tab=reminders" replace />} />
              <Route path="/settings/automated-comm" element={<Navigate to="/settings/communication?tab=automated" replace />} />
              <Route path="/settings/templates/email" element={<Navigate to="/settings/communication?tab=email" replace />} />
              <Route path="/settings/templates/sms" element={<Navigate to="/settings/communication?tab=sms" replace />} />
              <Route path="/settings/templates/whatsapp" element={<Navigate to="/settings/communication?tab=whatsapp" replace />} />
              <Route path="/settings/languages" element={<PermissionRoute adminOnly><LanguagesPage /></PermissionRoute>} />
              <Route path="/settings/roles" element={<PermissionRoute adminOnly><RolePermissions /></PermissionRoute>} />
              <Route path="/settings/users" element={<PermissionRoute adminOnly><UserManagement /></PermissionRoute>} />
              <Route path="/settings/backup" element={<PermissionRoute adminOnly><BackupExport /></PermissionRoute>} />
              <Route path="/settings/audit" element={<PermissionRoute adminOnly><AuditLogs /></PermissionRoute>} />
              <Route path="/settings/audit-logs" element={<Navigate to="/settings/audit" replace />} />
              <Route path="/settings/system" element={<PermissionRoute adminOnly><SystemInfo /></PermissionRoute>} />
              <Route path="/settings/system-info" element={<Navigate to="/settings/system" replace />} />
              {/* QA identities are an internal platform tool, never a clinic-admin setting. */}
              <Route path="/settings/qa" element={<PermissionRoute systemOwnerOnly><QAIdentities /></PermissionRoute>} />
              {/* AI receptionist provider config is a platform-level, security-sensitive tool -- system_owner only. */}
              <Route path="/settings/ai" element={<PermissionRoute systemOwnerOnly><AISettings /></PermissionRoute>} />
              <Route path="/commissions" element={<Navigate to="/reports/commissions" replace />} />
              <Route path="/medical-records" element={<Navigate to="/medical/records" replace />} />
              <Route path="/system/self-audit" element={<PermissionRoute adminOnly><SystemSelfAudit /></PermissionRoute>} />
            </Route>
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
    </TooltipProvider>
  );
}

const App = () => (
  <ErrorBoundary>
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <AuthProvider>
            <TenantBrandingProvider>
              <BrowserRouter>
                <BranchProvider>
                  <AppContent />
                </BranchProvider>
              </BrowserRouter>
            </TenantBrandingProvider>
        </AuthProvider>
      </I18nProvider>
    </QueryClientProvider>
  </ErrorBoundary>
);

export default App;
