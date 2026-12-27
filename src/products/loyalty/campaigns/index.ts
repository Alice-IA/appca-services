export {
  AUDIENCE_SEGMENTS,
  AUTOMATION_TRIGGERS,
  CAMPAIGN_TYPES,
  createCampaignBuilderSchema,
  createOrLaunchCampaign,
  getNotificationCenterData,
  handleCampaignAction,
  patchCampaignActionSchema,
  resolveEligibleAudienceCustomers,
  upsertAutomationSchema,
  upsertNotificationAutomation,
  type AudienceSegment,
  type AutomationTriggerType,
  type CampaignType,
} from "@/lib/features/campaigns/campaign-center-service";
export {
  createAndDispatchCampaign,
  previewCampaignAudience,
} from "@/lib/features/notifications/campaign-notification-service";
