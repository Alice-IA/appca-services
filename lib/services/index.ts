// ============================================================================
// Pulso — Centralized Server Domain Services Layer (§4 — 14 Core Domains)
// ============================================================================
// Consolidates all backend domain logic into a single typed façade over InsForge.

import {
  assertActiveSubscriptionForPublish,
  assertBusinessFeatureAccess,
  assignBranchToProduct,
  checkLimit,
  consumeUsage,
  getBusinessEntitlements,
  getFeatureUsage,
  getOrganizationProducts,
  getProductEntitlements,
  getProductSubscription,
  hasFeature,
  requireAuthorizedProductFeature,
  requireFeature,
} from "@/src/billing/entitlements";
import {
  PLAN_CATALOG,
  evaluateEntitlementAccess,
  listPlansForProduct,
} from "@/src/billing/plans";
import {
  listCatalogProducts,
  resolveCatalogProduct,
} from "@/src/billing/products";
import {
  createBillingCheckoutSession,
  createBillingPortalSession,
  getBillingOverview,
  reconcileOrganizationBilling,
  processStripeWebhookEvent,
  verifyStripeWebhookSignature,
} from "@/src/billing/stripe";
import {
  listOrganizationInvoices,
  listOrganizationSubscriptions,
} from "@/src/billing/subscriptions";
import {
  countActiveProductBranches,
  listProductBranchAssignments,
  setProductBranchAssignment,
} from "@/src/core/branches";
import {
  evaluateUserPermission,
  hasPermission,
  requirePermission,
} from "@/src/core/permissions";
import {
  createManualCustomer,
  getCustomerProfile,
  listBusinessCustomers,
  resendCustomerCardLink,
  updateCustomerStatus,
} from "@/lib/features/customers/customer-service";
import {
  archiveBusinessBranch,
  createBusinessBranch,
  listBusinessBranches,
  updateBusinessBranch,
} from "@/lib/features/identity/branch-service";
import {
  listUserBusinesses,
  onboardBusiness,
  updateBusinessSettings,
} from "@/lib/features/identity/business-service";
import {
  authenticateEmployeeByPin,
  createEmployeeWithPin,
  getEmployeeActivityAndSessions,
  resetEmployeePin,
  revokeOperatorSession,
  updateEmployeeDetails,
} from "@/lib/features/identity/employee-service";
import { enrollCustomerInProgram } from "@/lib/features/loyalty/enrollment-service";
import {
  adjustLoyaltyBalance,
  earnLoyaltyReward,
  redeemLoyaltyReward,
  reverseLoyaltyOperation,
  scanLoyaltyCard,
} from "@/lib/features/loyalty/loyalty-engine-service";
import {
  createLoyaltyProgram,
  createNewProgramRulesVersion,
  duplicateLoyaltyProgram,
  formatMovementsCsv,
  getProgramStatsAndMovements,
  transitionProgramStatus,
  updateLoyaltyProgramDetails,
} from "@/lib/features/loyalty/program-service";
import {
  uploadBrandAsset,
  validateBrandAssetInput,
} from "@/lib/features/storage/brand-asset-service";
import {
  createOrLaunchCampaign,
  getNotificationCenterData,
  handleCampaignAction,
  resolveEligibleAudienceCustomers,
  upsertNotificationAutomation,
} from "@/lib/features/campaigns/campaign-center-service";
import {
  claimPromotionCoupon,
  formatBenefitSummary,
  getPublicCouponByToken,
  redeemPromotionOrCoupon,
  validateScannedCoupon,
} from "@/lib/features/coupons/coupon-engine-service";
import { processCampaignDispatchOutboxEvent } from "@/lib/features/notifications/batch-campaign-dispatcher";
import {
  createAndDispatchCampaign,
  previewCampaignAudience,
  processNotificationOutboxEvent,
} from "@/lib/features/notifications/campaign-notification-service";
import {
  evaluateNotificationEligibility,
  getChannelProviderReadiness,
} from "@/lib/features/notifications/notification-guards";
import { processOutboxBatch } from "@/lib/features/outbox/outbox-processor";
import {
  generateExecutiveSummary,
  generatePeriodHighlights,
} from "@/lib/features/reports/metrics-math";
import { resolveReportPeriodWindow } from "@/lib/features/reports/period-window";
import { fetchLiveReportsOverview } from "@/lib/features/reports/reports-service";
import {
  buildAppleCouponPassJson,
  buildApplePassJson,
  buildApplePromotionalPassField,
  getAppleWalletSigningReadiness,
} from "@/lib/features/wallet/apple-wallet";
import {
  addGoogleLoyaltyObjectMessage,
  generateAddToGoogleOfferWalletLink,
  generateAddToGoogleWalletLink,
  isGoogleWalletConfigured,
} from "@/lib/features/wallet/google-wallet";
import {
  issueGoogleWalletSaveLink,
  syncAccountWallets,
} from "@/lib/features/wallet/wallet-sync-service";
import {
  evaluateSystemConfigStatus,
  getStripeConfigReadiness,
} from "@/lib/insforge/config-status";
import {
  requireActiveBranchesInBusiness,
  requireAuthenticatedUser,
  requireBusinessRole,
  requireVerifiedOperatorSession,
} from "@/lib/security/tenant-auth";

export const authService = {
  requireAuthenticatedUser,
  requireBusinessRole,
  requireActiveBranchesInBusiness,
  requireVerifiedOperatorSession,
};

export const businessService = {
  onboardBusiness,
  listUserBusinesses,
  updateBusinessSettings,
};

export const branchService = {
  listBusinessBranches,
  createBusinessBranch,
  updateBusinessBranch,
  archiveBusinessBranch,
  listProductBranchAssignments,
  countActiveProductBranches,
  setProductBranchAssignment,
  assignBranchToProduct,
};

export const permissionService = {
  evaluateUserPermission,
  hasPermission,
  requirePermission,
  requireAuthorizedProductFeature,
};

export const employeeService = {
  createEmployeeWithPin,
  updateEmployeeDetails,
  getEmployeeActivityAndSessions,
  resetEmployeePin,
  authenticateEmployeeByPin,
  revokeOperatorSession,
};

export const customerService = {
  listBusinessCustomers,
  getCustomerProfile,
  createManualCustomer,
  updateCustomerStatus,
  resendCustomerCardLink,
};

export const loyaltyService = {
  createLoyaltyProgram,
  updateLoyaltyProgramDetails,
  duplicateLoyaltyProgram,
  getProgramStatsAndMovements,
  formatMovementsCsv,
  createNewProgramRulesVersion,
  transitionProgramStatus,
  enrollCustomerInProgram,
  uploadBrandAsset,
  validateBrandAssetInput,
};

export const transactionService = {
  scanLoyaltyCard,
  earnLoyaltyReward,
  redeemLoyaltyReward,
  reverseLoyaltyOperation,
  adjustLoyaltyBalance,
};

export const walletService = {
  syncAccountWallets,
  issueGoogleWalletSaveLink,
  generateAddToGoogleWalletLink,
  generateAddToGoogleOfferWalletLink,
  addGoogleLoyaltyObjectMessage,
  isGoogleWalletConfigured,
  buildApplePassJson,
  buildAppleCouponPassJson,
  buildApplePromotionalPassField,
  getAppleWalletSigningReadiness,
  processOutboxBatch,
};

export const reportService = {
  fetchLiveReportsOverview,
  resolveReportPeriodWindow,
  generateExecutiveSummary,
  generatePeriodHighlights,
};

export const notificationService = {
  previewCampaignAudience,
  processNotificationOutboxEvent,
  processCampaignDispatchOutboxEvent,
  getChannelProviderReadiness,
  evaluateNotificationEligibility,
};

export const campaignService = {
  createAndDispatchCampaign,
  previewCampaignAudience,
  createOrLaunchCampaign,
  handleCampaignAction,
  getNotificationCenterData,
  resolveEligibleAudienceCustomers,
  upsertNotificationAutomation,
};

export const couponService = {
  claimPromotionCoupon,
  validateScannedCoupon,
  redeemPromotionOrCoupon,
  getPublicCouponByToken,
  formatBenefitSummary,
};

export const entitlementsService = {
  getOrganizationProducts,
  getProductSubscription,
  getProductEntitlements,
  hasFeature,
  requireFeature,
  checkLimit,
  consumeUsage,
  getFeatureUsage,
  assignBranchToProduct,
  requireAuthorizedProductFeature,
};

export const billingService = {
  PLAN_CATALOG,
  listCatalogProducts,
  resolveCatalogProduct,
  listPlansForProduct,
  listOrganizationSubscriptions,
  listOrganizationInvoices,
  getStripeConfigReadiness,
  getBillingOverview,
  reconcileOrganizationBilling,
  getBusinessEntitlements,
  evaluateEntitlementAccess,
  assertBusinessFeatureAccess,
  assertActiveSubscriptionForPublish,
  createBillingCheckoutSession,
  createBillingPortalSession,
  verifyStripeWebhookSignature,
  processStripeWebhookEvent,
};

export const settingsService = {
  updateBusinessSettings,
  evaluateSystemConfigStatus,
};
