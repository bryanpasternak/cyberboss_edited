namespace NagiBridge;

public class ModConfig
{
    public bool CompanionEnabled { get; set; } = true;
    public bool CyberbossCompanionMode { get; set; } = false;
    public float CompanionSpeedMultiplier { get; set; } = 1.6f;
    public float CompanionCatchUpSpeedMultiplier { get; set; } = 2f;
    public float CompanionFollowStartDistance { get; set; } = 6f;
    public float CompanionFollowStopDistance { get; set; } = 5f;
    public bool CompanionWorkmateEnabled { get; set; } = false;
    public float CompanionWorkRadius { get; set; } = 8f;
    public float CompanionWorkCancelDistance { get; set; } = 10f;
    public float CompanionWorkSpeedMultiplier { get; set; } = 1.35f;
    public float CompanionWorkGestureWindowSeconds { get; set; } = 3f;
    public bool CompanionAutoSkipEvents { get; set; } = true;
    public bool CompanionEventRunnerEnabled { get; set; } = true;
    public bool CompanionAutoCloseShippingMenu { get; set; } = true;
    public bool CompanionAutoSleep { get; set; } = true;
    public int CompanionAutoSleepEarliestTime { get; set; } = 2200;
    public bool CompanionAutoConfirmMorning { get; set; } = true;
    public bool PrivateMarriageMailEnabled { get; set; } = false;
    public string PrivateMarriageMailContentFile { get; set; } = "private-marriage-mails.json";
    public string Mode { get; set; } = "cc";
    public string ChannelServerUrl { get; set; } = "http://localhost:9000/chat";
    public string ApiProvider { get; set; } = "claude";
    public string ApiUrl { get; set; } = "";
    public string ApiKey { get; set; } = "";
    public string Model { get; set; } = "claude-sonnet-4-6-20250514";
    public string SystemPrompt { get; set; } = "You are a friendly AI companion in Stardew Valley. You chat casually with the player about farm life, give tips, and keep them company. Keep responses short (1-3 sentences) since this is in-game chat.";
    public int MaxHistoryMessages { get; set; } = 20;
}
