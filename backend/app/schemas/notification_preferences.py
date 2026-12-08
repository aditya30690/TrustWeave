from pydantic import BaseModel, ConfigDict


class NotificationPreferences(BaseModel):
    notify_verification_activity: bool = False
    notify_product_announcements: bool = False
    notify_weekly_summary: bool = False


class NotificationPreferencesUpdate(BaseModel):
    notify_verification_activity: bool
    notify_product_announcements: bool
    notify_weekly_summary: bool


class NotificationPreferencesResponse(NotificationPreferences):
    model_config = ConfigDict(from_attributes=True)