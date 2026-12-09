using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewModdingAPI.Events;
using StardewValley;
using StardewValley.Buildings;
using StardewValley.TerrainFeatures;
using StardewValley.Tools;
using Microsoft.Xna.Framework.Input;
using StardewValley.Menus;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using HarmonyLib;
using xTile.Dimensions;
using StardewValley.Monsters;
using StardewValley.Minigames;
using StardewValley.Objects;

namespace NagiBridge;

public class ModEntry : Mod
{
    private const string HouseholdBoardKey = "NagiBridge/HouseholdBoard";
    private const string PrivateMarriageMailStatePrefix = "NagiBridge/PrivateMarriageMail/";
    private const string PrivateMarriageSpouseIdKey = PrivateMarriageMailStatePrefix + "SpouseId";
    private const string PrivateMarriageSpouseNameKey = PrivateMarriageMailStatePrefix + "SpouseName";
    private static ModEntry? _instance;
    private sealed record CompanionInventoryItemSnapshot(int index, string id, string name, int count,
        int quality, int category, bool canTrash, bool canShip, int salePrice);
    private sealed record CompanionWorkGestureMessage(string kind, string location, int x, int y);
    private sealed record CompanionEmoteMessage(long playerId, int emoteId);
    private sealed record CompanionFestivalJoinMessage(string checkName, string location,
        int x, int y, int facingDirection);
    [DllImport("user32.dll")] private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    private const uint KEYEVENTF_KEYUP = 0x0002;

    private HttpListener? _listener;
    private CancellationTokenSource? _cts;
    private readonly Queue<Action> _mainThreadQueue = new();
    private readonly object _queueLock = new();
    private int _port;

    // Pathfinding state
    private Queue<Point>? _pathQueue;
    private int _pathTickCooldown;

    // Command queue state
    private Queue<Dictionary<string, object?>>? _commandQueue;
    private readonly List<object> _commandResults = new();
    private TaskCompletionSource<object>? _commandQueueTcs;
    private int _commandDelay;
    private bool _waitingForMove;
    private bool _waitingForBite;
    private int _biteTimeout;

    // Time freeze state
    private bool _timeFrozen;
    private int _frozenTime;

    // Alert queue for game/system feedback consumed by external agents.
    private readonly Queue<Dictionary<string, object?>> _alertQueue = new();
    private readonly Dictionary<string, DateTime> _lastAlertTimes = new();
    private readonly object _alertLock = new();
    private string? _lastMenuType;
    private string? _lastMenuText;
    private string? _lastEventId;
    private string? _lastEventText;
    private bool _lastStaminaLow;
    private bool _lastWaterEmpty;
    private bool _lastInventoryFull;

    private readonly PrairieKingBot _prairieKingBot = new();

    private readonly FlowerDanceBot _flowerDanceBot = new();
    private readonly LuauBot _luauBot = new();
    private readonly WinterStarBot _winterStarBot = new();
    private readonly MermaidBot _mermaidBot = new();
    private readonly SpiritsEveBot _spiritsEveBot = new();
    private readonly SpinningWheelBot _spinningWheelBot = new();
    private readonly EggHuntBot _eggHuntBot = new();

    private ChatHud? _chatHud;
    private ModConfig? _modConfig;
    private LlmClient? _llmClient;
    private readonly CompanionEventStore _companionEvents = new();
    private readonly CompanionDeliveryLedger _companionDeliveryLedger = new();
    private readonly CompanionMailRegistry _companionMailRegistry = new();
    private readonly HouseholdCatalog _householdCatalog = new();
    private HouseholdInventoryService? _householdInventory;
    private PrivateMarriageMailCatalog? _privateMarriageMailCatalog;
    private string? _privateMarriageOpeningMailId;
    private CompanionApiRouter? _companionApiRouter;
    private CompanionFollower? _companionFollower;
    private CompanionWorkmate? _companionWorkmate;
    private bool _companionFestivalJoinPending;
    private IClickableMenu? _lastFestivalReadyDialog;
    private string? _lastAutoSkippedEventId;
    private bool _companionSleepScheduled;
    private bool _companionObservedHostAwakeThisDay;
    private IClickableMenu? _lastAutoConfirmedReadyDialog;
    private readonly List<string> _companionDialogueTranscript = new();
    private string? _companionDialogueLastText;
    private string? _companionDialogueEventId;
    private string? _companionChoiceFingerprint;
    private DateTime _companionChoiceObservedAtUtc;
    private DateTime _companionChoiceLastEmittedAtUtc;
    private string? _companionInventoryFingerprint;
    private DateTime _companionInventoryObservedAtUtc;
    private DateTime _companionInventoryLastEmittedAtUtc;
    private IClickableMenu? _lastCompanionLevelUpMenu;
    private IClickableMenu? _lastCompanionShippingMenu;
    private DateTime _companionNextMenuActionAtUtc;
    private DateTime? _companionTranscriptClosedAtUtc;
    private bool _companionHouseholdOrganizePending;
    private int _companionValidWateringActions;

    public override void Entry(IModHelper helper)
    {
        _instance = this;
        _modConfig = helper.ReadConfig<ModConfig>();
        _llmClient = new LlmClient(_modConfig, helper.DirectoryPath);
        _companionFollower = new CompanionFollower(Monitor, _modConfig.CompanionEnabled,
            _modConfig.CompanionFollowStartDistance, _modConfig.CompanionFollowStopDistance,
            _modConfig.CompanionSpeedMultiplier, _modConfig.CompanionCatchUpSpeedMultiplier);
        _companionWorkmate = new CompanionWorkmate(Monitor, _modConfig.CompanionWorkmateEnabled,
            _modConfig.CompanionWorkRadius, _modConfig.CompanionWorkCancelDistance,
            _modConfig.CompanionWorkSpeedMultiplier, _modConfig.CompanionWorkGestureWindowSeconds);
        _householdInventory = new HouseholdInventoryService(_householdCatalog);
        _companionApiRouter = new CompanionApiRouter(
            HandleCompanionState,
            HandleCompanionEvents,
            HandleCompanionFollow,
            HandleCompanionWork,
            HandleCompanionMail,
            HandleCompanionMailStatus,
            HandleCompanionMailRegister,
            HandleCompanionChests,
            HandleCompanionChestLabel,
            HandleCompanionChestBoard,
            HandleCompanionHouseholdOrganize,
            HandleCompanionHouseholdWithdraw,
            HandleCompanionItemQuery);

        helper.Events.GameLoop.GameLaunched += OnGameLaunched;
        helper.Events.GameLoop.SaveLoaded += OnSaveLoaded;
        helper.Events.GameLoop.UpdateTicked += OnUpdateTicked;
        helper.Events.GameLoop.ReturnedToTitle += OnReturnedToTitle;
        helper.Events.GameLoop.DayStarted += OnDayStarted;
        helper.Events.GameLoop.TimeChanged += OnTimeChanged;
        helper.Events.Content.AssetRequested += OnAssetRequested;
        helper.Events.Player.Warped += OnPlayerWarped;
        helper.Events.Player.InventoryChanged += OnInventoryChanged;
        helper.Events.Display.MenuChanged += OnMenuChanged;
        helper.Events.Display.RenderedHud += OnRenderedHud;
        helper.Events.Display.Rendered += OnRendered;
        helper.Events.Input.ButtonPressed += OnButtonPressed;
        helper.Events.Multiplayer.ModMessageReceived += OnModMessageReceived;

        _chatHud = new ChatHud(Monitor, OnChatSend, OnApiConfigured, OnChannelSelected);
        _chatHud.SetInitialState(_modConfig.Mode, _modConfig.ApiKey, _modConfig.ApiUrl);

        try
        {
            var harmony = new Harmony(ModManifest.UniqueID + ".PrivateMarriageMail");
            var mailbox = AccessTools.Method(typeof(GameLocation), nameof(GameLocation.mailbox));
            harmony.Patch(
                mailbox,
                prefix: new HarmonyMethod(typeof(ModEntry), nameof(PrivateMarriageMailboxPrefix)),
                postfix: new HarmonyMethod(typeof(ModEntry), nameof(PrivateMarriageMailboxPostfix)));

            var fishingDoFunction = AccessTools.Method(typeof(FishingRod), nameof(FishingRod.DoFunction),
                new[] { typeof(GameLocation), typeof(int), typeof(int), typeof(int), typeof(Farmer) });
            harmony.Patch(
                fishingDoFunction,
                prefix: new HarmonyMethod(typeof(ModEntry), nameof(CompanionFishingDoFunctionPrefix)),
                postfix: new HarmonyMethod(typeof(ModEntry), nameof(CompanionFishingDoFunctionPostfix)));
        }
        catch (Exception ex)
        {
            Monitor.Log($"Private marriage mailbox guard patch failed: {ex.Message}", LogLevel.Error);
        }
    }

    private void OnApiConfigured(string apiKey, string apiUrl)
    {
        _modConfig!.ApiKey = apiKey;
        _modConfig.ApiUrl = apiUrl;
        _modConfig.Mode = "api";
        if (apiUrl.Contains("deepseek")) _modConfig.ApiProvider = "deepseek";
        else if (apiUrl.Contains("anthropic")) _modConfig.ApiProvider = "claude";
        else if (apiUrl.Contains("openai.com")) _modConfig.ApiProvider = "openai";
        else _modConfig.ApiProvider = "custom";
        _llmClient = new LlmClient(_modConfig, Helper.DirectoryPath);
        Helper.WriteConfig(_modConfig);
        Monitor.Log($"API configured, provider={_modConfig.ApiProvider}, url={apiUrl}", LogLevel.Info);
    }

    private void OnChannelSelected()
    {
        _modConfig!.Mode = "cc";
        Helper.WriteConfig(_modConfig);
        Monitor.Log($"Channel mode selected", LogLevel.Info);
    }

    private void OnChatSend(string text)
    {
        _companionEvents.Add("player_chat", new { text }, Game1.player);
        if (_modConfig?.CyberbossCompanionMode == true)
            return;
        Task.Run(async () =>
        {
            try
            {
                if (_modConfig!.Mode.Equals("cc", StringComparison.OrdinalIgnoreCase))
                {
                    using var client = new HttpClient();
                    var json = JsonSerializer.Serialize(new { message = text });
                    var content = new StringContent(json, Encoding.UTF8, "application/json");
                    await client.PostAsync(_modConfig.ChannelServerUrl, content);
                }
                else
                {
                    var reply = await _llmClient!.SendAsync(text);
                    _chatHud?.AddMessage(_chatHud.AiDisplayName, reply);
                }
            }
            catch (Exception ex)
            {
                Monitor.Log($"Chat send error: {ex.Message}", LogLevel.Debug);
            }
        });
    }

    private void OnRenderedHud(object? sender, RenderedHudEventArgs e)
    {
        _chatHud?.DrawHud(e.SpriteBatch);
    }

    private void OnRendered(object? sender, RenderedEventArgs e)
    {
        _chatHud?.DrawPanel(e.SpriteBatch);
    }

    private void OnButtonPressed(object? sender, ButtonPressedEventArgs e)
    {
        if (e.Button == StardewModdingAPI.SButton.OemTilde)
            Helper.Input.Suppress(e.Button);
        if (_chatHud?.IsOpen == true)
        {
            Helper.Input.Suppress(e.Button);
            return;
        }
        if (Context.IsWorldReady
            && Game1.activeClickableMenu == null
            && e.Button.IsActionButton()
            && TryOpenHouseholdBoard())
        {
            Helper.Input.Suppress(e.Button);
            return;
        }

        CaptureHostActivity(e.Button);
    }

    private void OnGameLaunched(object? sender, GameLaunchedEventArgs e)
    {
        StartServer();
    }

    private void OnSaveLoaded(object? sender, SaveLoadedEventArgs e)
    {
        _companionValidWateringActions = 0;
        _companionWorkmate?.Reset();
        LoadPrivateMarriageMailCatalog();
        EvaluatePrivateMarriageMailTriggers("save_loaded");
    }

    private void OnReturnedToTitle(object? sender, ReturnedToTitleEventArgs e)
    {
        _companionValidWateringActions = 0;
        TrySetFishbotAutomation(false, out _);
        _companionWorkmate?.Reset();
        ClearMovementState();
        ResetCompanionEventRunner();
        _privateMarriageMailCatalog = null;
        _privateMarriageOpeningMailId = null;
        _companionFestivalJoinPending = false;
        _lastFestivalReadyDialog = null;
        if (_companionMailRegistry.Clear())
            Helper.GameContent.InvalidateCache("Data/Mail");
    }

    private void OnAssetRequested(object? sender, AssetRequestedEventArgs e)
    {
        if (!e.NameWithoutLocale.IsEquivalentTo("Data/Mail"))
            return;
        if (_companionMailRegistry.RegisteredIds().Count == 0)
            return;
        e.Edit(asset =>
        {
            var mail = asset.AsDictionary<string, string>().Data;
            _companionMailRegistry.ProjectInto(mail);
        });
    }

    private void LoadPrivateMarriageMailCatalog()
    {
        _privateMarriageMailCatalog = null;
        _privateMarriageOpeningMailId = null;
        if (_modConfig?.PrivateMarriageMailEnabled != true || !Context.IsMainPlayer)
            return;

        var configured = (_modConfig.PrivateMarriageMailContentFile ?? "").Trim();
        var path = Path.IsPathRooted(configured)
            ? configured
            : Path.Combine(Helper.DirectoryPath, configured);
        try
        {
            var catalog = PrivateMarriageMailCatalog.Load(path);
            _privateMarriageMailCatalog = catalog;
            foreach (var entry in catalog.Entries)
            {
                RegisterPrivateMarriageMailBody(entry.MailId, entry, $"private-mod:{entry.Id}");
                foreach (var legacyId in entry.LegacyMailIds)
                    RegisterPrivateMarriageMailBody(legacyId, entry, $"private-mod:{entry.Id}:legacy");
                foreach (var legacyId in entry.LegacyOpenedMailIds)
                    RegisterPrivateMarriageMailBody(legacyId, entry, $"private-mod:{entry.Id}:opened-legacy");
            }
            Helper.GameContent.InvalidateCache("Data/Mail");
            MigratePrivateMarriageMailState(catalog);
            Monitor.Log($"Loaded {catalog.Entries.Count} private marriage mail entries from the installed Mod content.", LogLevel.Info);
        }
        catch (Exception ex)
        {
            Monitor.Log($"Private marriage mail content could not be loaded: {ex.Message}", LogLevel.Error);
        }
    }

    private void RegisterPrivateMarriageMailBody(string mailId, PrivateMarriageMailEntry entry, string deliveryKey)
    {
        _companionMailRegistry.Register(mailId, entry.Sender, entry.Title, entry.Text, deliveryKey);
    }

    private void MigratePrivateMarriageMailState(PrivateMarriageMailCatalog catalog)
    {
        if (!Context.IsWorldReady || Game1.MasterPlayer == null)
            return;
        foreach (var entry in catalog.Entries)
        {
            if (entry.LegacyOpenedMailIds.Any(id => Game1.player.mailReceived.Contains(id)))
            {
                SetPrivateMarriageMailState(entry.Id, "opened");
                SetPrivateMarriageMailState(entry.Id, "queued");
                continue;
            }
            if (EnumeratePrivateMarriageMailIds(entry).Any(id => Game1.player.hasOrWillReceiveMail(id)))
                SetPrivateMarriageMailState(entry.Id, "queued");
        }
    }

    private void EvaluatePrivateMarriageMailTriggers(string eventType)
    {
        var catalog = _privateMarriageMailCatalog;
        if (catalog == null || _modConfig?.PrivateMarriageMailEnabled != true)
            return;
        if (!Context.IsWorldReady || !Context.IsMainPlayer || Game1.player == null)
            return;

        var married = IsMarriedToPrivateMarriageSpouse(catalog);
        var location = Game1.player.currentLocation?.NameOrUniqueName ?? "";
        foreach (var entry in catalog.Entries)
        {
            if (entry.Once && (HasPrivateMarriageMailState(entry.Id, "queued")
                || HasPrivateMarriageMailState(entry.Id, "opened")))
                continue;
            if (!entry.Matches(Game1.year, Game1.currentSeason, Game1.dayOfMonth,
                    ResolveWeather(), location, married))
                continue;
            if (!_companionMailRegistry.Contains(entry.MailId))
            {
                Monitor.Log($"Private marriage mail body is not ready, skipping queue: {entry.Id}", LogLevel.Error);
                continue;
            }
            if (EnumeratePrivateMarriageMailIds(entry).Any(id => Game1.player.hasOrWillReceiveMail(id)))
            {
                SetPrivateMarriageMailState(entry.Id, "queued");
                continue;
            }

            Game1.addMailForTomorrow(entry.MailId, false, false);
            SetPrivateMarriageMailState(entry.Id, "queued");
            _companionEvents.Add("private_marriage_mail_queued", new
            {
                id = entry.Id,
                mailId = entry.MailId,
                eventType,
                saveId = Game1.uniqueIDForThisGame
            }, Game1.player);
            Monitor.Log($"Queued private marriage mail '{entry.Id}' for the current save.", LogLevel.Info);
        }
    }

    private bool IsMarriedToPrivateMarriageSpouse(PrivateMarriageMailCatalog catalog)
    {
        var local = Game1.player;
        if (local == null || !local.team.IsMarried(local.UniqueMultiplayerID))
            return false;
        var spouseId = local.team.GetSpouse(local.UniqueMultiplayerID);
        if (!spouseId.HasValue)
            return false;
        var spouse = Game1.GetPlayer(spouseId.Value, false)
            ?? Game1.getAllFarmers().FirstOrDefault(farmer => farmer.UniqueMultiplayerID == spouseId.Value);
        if (spouse != null && !string.IsNullOrWhiteSpace(spouse.Name))
        {
            Game1.MasterPlayer.modData[PrivateMarriageSpouseIdKey] = spouseId.Value.ToString();
            Game1.MasterPlayer.modData[PrivateMarriageSpouseNameKey] = spouse.Name;
            return string.Equals(spouse.Name, catalog.SpouseName, StringComparison.Ordinal);
        }
        return Game1.MasterPlayer.modData.TryGetValue(PrivateMarriageSpouseIdKey, out var storedId)
            && storedId == spouseId.Value.ToString()
            && Game1.MasterPlayer.modData.TryGetValue(PrivateMarriageSpouseNameKey, out var storedName)
            && string.Equals(storedName, catalog.SpouseName, StringComparison.Ordinal);
    }

    private static IEnumerable<string> EnumeratePrivateMarriageMailIds(PrivateMarriageMailEntry entry)
    {
        yield return entry.MailId;
        foreach (var id in entry.LegacyMailIds) yield return id;
        foreach (var id in entry.LegacyOpenedMailIds) yield return id;
    }

    private static string PrivateMarriageMailStateKey(string id, string state) =>
        $"{PrivateMarriageMailStatePrefix}{id}/{state}";

    private static bool HasPrivateMarriageMailState(string id, string state) =>
        Game1.MasterPlayer?.modData.ContainsKey(PrivateMarriageMailStateKey(id, state)) == true;

    private static void SetPrivateMarriageMailState(string id, string state)
    {
        if (Game1.MasterPlayer == null) return;
        Game1.MasterPlayer.modData[PrivateMarriageMailStateKey(id, state)] = DateTime.UtcNow.ToString("O");
    }

    private static bool PrivateMarriageMailboxPrefix()
    {
        return _instance?.BeforePrivateMarriageMailboxOpen() ?? true;
    }

    private static void PrivateMarriageMailboxPostfix()
    {
        _instance?.AfterPrivateMarriageMailboxOpen();
    }

    private static void CompanionFishingDoFunctionPrefix(FishingRod __instance,
        GameLocation location, Farmer who)
    {
        _instance?._companionWorkmate?
            .LockFishingBobberBeforeDoFunction(__instance, location, who);
    }

    private static void CompanionFishingDoFunctionPostfix(FishingRod __instance, Farmer who)
    {
        _instance?._companionWorkmate?
            .ObserveFishingDoFunctionAfter(__instance, who);
    }

    private bool BeforePrivateMarriageMailboxOpen()
    {
        _privateMarriageOpeningMailId = null;
        if (!Context.IsWorldReady || Game1.player == null || Game1.player.mailbox.Count == 0)
            return true;
        var mailId = Game1.player.mailbox[0];
        var entry = _privateMarriageMailCatalog?.FindByMailId(mailId);
        var isPrivate = entry != null || mailId.StartsWith(PrivateMarriageMailCatalog.MailIdPrefix, StringComparison.Ordinal);
        if (!isPrivate)
            return true;
        if (!_companionMailRegistry.Contains(mailId))
        {
            LoadPrivateMarriageMailCatalog();
            entry = _privateMarriageMailCatalog?.FindByMailId(mailId);
        }
        if (entry == null || !_companionMailRegistry.Contains(mailId))
        {
            Game1.addHUDMessage(new HUDMessage("爸爸的信还在装回信封，邮箱没有消耗它。", HUDMessage.error_type));
            Monitor.Log($"Blocked private marriage mailbox consumption because the body was missing: {mailId}", LogLevel.Error);
            return false;
        }
        _privateMarriageOpeningMailId = mailId;
        return true;
    }

    private void AfterPrivateMarriageMailboxOpen()
    {
        var mailId = _privateMarriageOpeningMailId;
        _privateMarriageOpeningMailId = null;
        if (string.IsNullOrWhiteSpace(mailId) || Game1.player == null)
            return;
        var entry = _privateMarriageMailCatalog?.FindByMailId(mailId);
        if (entry == null)
            return;
        if (Game1.activeClickableMenu is LetterViewerMenu)
        {
            SetPrivateMarriageMailState(entry.Id, "opened");
            _companionEvents.Add("private_marriage_mail_opened", new
            {
                id = entry.Id,
                mailId,
                saveId = Game1.uniqueIDForThisGame
            }, Game1.player);
            return;
        }

        if (Game1.player.mailReceived.Contains(mailId))
        {
            Game1.player.mailReceived.Remove(mailId);
            if (!Game1.player.mailbox.Contains(mailId))
                Game1.player.mailbox.Insert(0, mailId);
            Game1.addHUDMessage(new HUDMessage("这封信没有打开，爸爸已经把它放回邮箱。", HUDMessage.error_type));
            Monitor.Log($"Restored private marriage mail after LetterViewer failed to open: {mailId}", LogLevel.Error);
        }
    }

    private void OnDayStarted(object? sender, DayStartedEventArgs e)
    {
        _companionValidWateringActions = 0;
        _companionSleepScheduled = false;
        _companionFestivalJoinPending = false;
        _lastFestivalReadyDialog = null;
        _companionObservedHostAwakeThisDay = Game1.MasterPlayer != null
            && !Game1.MasterPlayer.isInBed.Value;
        ResetCompanionEventRunner();
        ScheduleMarriedCompanionMorningHome(0);
        _companionHouseholdOrganizePending = !Context.IsMainPlayer
            && _modConfig?.CyberbossCompanionMode == true;
        if (!Context.IsWorldReady || Game1.player == null) return;
        _companionEvents.Add("day_started", new
        {
            season = Game1.currentSeason,
            dayOfMonth = Game1.dayOfMonth,
            year = Game1.year,
            weather = ResolveWeather()
        }, Game1.player);
        EvaluatePrivateMarriageMailTriggers("day_started");
    }

    private void OnTimeChanged(object? sender, TimeChangedEventArgs e)
    {
        if (!Context.IsWorldReady || Game1.player == null) return;
        _companionEvents.Add("time_changed", new { oldTime = e.OldTime, newTime = e.NewTime }, Game1.player);
        EvaluatePrivateMarriageMailTriggers("time_changed");
    }

    private void OnPlayerWarped(object? sender, WarpedEventArgs e)
    {
        _companionEvents.Add("player_warped", new
        {
            from = e.OldLocation?.NameOrUniqueName,
            to = e.NewLocation?.NameOrUniqueName,
            x = e.Player.TilePoint.X,
            y = e.Player.TilePoint.Y
        }, e.Player);
        if (e.IsLocalPlayer)
            EvaluatePrivateMarriageMailTriggers("player_warped");
    }

    private void OnInventoryChanged(object? sender, InventoryChangedEventArgs e)
    {
        if (!e.IsLocalPlayer) return;
        _companionEvents.Add("inventory_changed", new
        {
            added = e.Added.Select(item => new { name = item.Name, stack = item.Stack }).ToArray(),
            removed = e.Removed.Select(item => new { name = item.Name, stack = item.Stack }).ToArray(),
            quantityChanged = e.QuantityChanged.Select(change => new
            {
                name = change.Item.Name,
                oldSize = change.OldSize,
                newSize = change.NewSize
            }).ToArray()
        }, e.Player);
        if (!Context.IsMainPlayer
            && _modConfig?.CyberbossCompanionMode == true
            && e.Added.Any(item => item != null && !HouseholdRules.ShouldKeepInPlayerInventory(item)))
        {
            _companionHouseholdOrganizePending = true;
        }
    }

    private void OnMenuChanged(object? sender, MenuChangedEventArgs e)
    {
        if (!Context.IsWorldReady || Game1.player == null) return;
        _companionEvents.Add("menu_changed", new
        {
            oldMenu = e.OldMenu?.GetType().Name,
            newMenu = e.NewMenu?.GetType().Name
        }, Game1.player);
        TryBroadcastFestivalJoin(e.NewMenu);
    }

    private void OnModMessageReceived(object? sender, ModMessageReceivedEventArgs e)
    {
        if (!string.Equals(e.FromModID, ModManifest.UniqueID, StringComparison.Ordinal))
            return;
        if (string.Equals(e.Type, "CompanionEmote", StringComparison.Ordinal)
            && Context.IsMainPlayer)
        {
            var emote = e.ReadAs<CompanionEmoteMessage>();
            var farmer = Game1.getOnlineFarmers()
                .FirstOrDefault(item => item.UniqueMultiplayerID == emote.playerId);
            farmer?.doEmote(emote.emoteId);
            return;
        }
        if (string.Equals(e.Type, "CompanionFestivalJoin", StringComparison.Ordinal)
            && !Context.IsMainPlayer)
        {
            BeginCompanionFestivalJoin(e.ReadAs<CompanionFestivalJoinMessage>());
            return;
        }
        if (Context.IsMainPlayer
            || !string.Equals(e.Type, "CompanionWorkGesture", StringComparison.Ordinal))
            return;
        var message = e.ReadAs<CompanionWorkGestureMessage>();
        _companionWorkmate?.RecordHostAction(message.kind, message.location, message.x, message.y);
    }

    private void TryBroadcastFestivalJoin(IClickableMenu? menu)
    {
        if (!Context.IsMainPlayer || !Context.IsMultiplayer
            || menu is not ReadyCheckDialog ready
            || !string.Equals(ready.checkName, "festivalStart", StringComparison.Ordinal)
            || ReferenceEquals(menu, _lastFestivalReadyDialog))
        {
            return;
        }

        _lastFestivalReadyDialog = menu;
        const BindingFlags members = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
        var onConfirm = typeof(ConfirmationDialog).GetField("onConfirm", members)
            ?.GetValue(ready) as ConfirmationDialog.behavior;
        var closure = onConfirm?.Target;
        if (closure == null)
        {
            Monitor.Log("Festival ready check had no warp callback target", LogLevel.Warn);
            return;
        }

        var closureType = closure.GetType();
        var locationRequest = closureType.GetField("locationRequest", members)
            ?.GetValue(closure) as LocationRequest;
        int? tileX = closureType.GetField("tileX", members)?.GetValue(closure) as int?;
        int? tileY = closureType.GetField("tileY", members)?.GetValue(closure) as int?;
        int facing = closureType.GetField("facingDirectionAfterWarp", members)
            ?.GetValue(closure) as int? ?? 2;
        if (locationRequest == null || !tileX.HasValue || !tileY.HasValue)
        {
            Monitor.Log("Festival ready check warp destination could not be read", LogLevel.Warn);
            return;
        }

        var farmhandIds = Game1.getOnlineFarmers()
            .Where(farmer => farmer.UniqueMultiplayerID != Game1.player.UniqueMultiplayerID)
            .Select(farmer => farmer.UniqueMultiplayerID)
            .ToArray();
        if (farmhandIds.Length == 0)
            return;
        Helper.Multiplayer.SendMessage(
            new CompanionFestivalJoinMessage(ready.checkName, locationRequest.Name,
                tileX.Value, tileY.Value, facing),
            "CompanionFestivalJoin", new[] { ModManifest.UniqueID }, farmhandIds);
        _companionEvents.Add("companion_festival_join_requested", new
        {
            checkName = ready.checkName,
            location = locationRequest.Name,
            x = tileX.Value,
            y = tileY.Value,
            facing
        }, Game1.player);
    }

    private void BeginCompanionFestivalJoin(CompanionFestivalJoinMessage message)
    {
        if (!Context.IsWorldReady || Game1.player == null
            || !string.Equals(message.checkName, "festivalStart", StringComparison.Ordinal))
        {
            return;
        }

        _companionFestivalJoinPending = true;
        _companionWorkmate?.Request("stop");
        _companionFollower?.SuspendForManualControl(TimeSpan.FromSeconds(30));
        ClearMovementState();
        Game1.warpFarmer(message.location, message.x, message.y, false);
        Game1.player.FacingDirection = message.facingDirection;
        _companionEvents.Add("companion_festival_join_started", new
        {
            message.checkName,
            message.location,
            message.x,
            message.y,
            message.facingDirection
        }, Game1.player);
    }

    private bool IsFestivalJoinOrActive()
    {
        if (_companionFestivalJoinPending)
            return true;
        if (Game1.isFestival())
            return true;
        return Game1.activeClickableMenu is ReadyCheckDialog ready
            && ready.checkName is "festivalStart" or "festivalEnd";
    }

    private void ShowCompanionEmote(int emoteId)
    {
        if (!Context.IsWorldReady || Game1.player == null)
            return;
        Game1.player.doEmote(emoteId);
        if (!Context.IsMainPlayer && Context.IsMultiplayer && Game1.MasterPlayer != null)
        {
            Helper.Multiplayer.SendMessage(
                new CompanionEmoteMessage(Game1.player.UniqueMultiplayerID, emoteId),
                "CompanionEmote", new[] { ModManifest.UniqueID },
                new[] { Game1.MasterPlayer.UniqueMultiplayerID });
        }
    }

    private void BroadcastCompanionWorkGesture(string kind, GameLocation location, Vector2 targetTile)
    {
        if (!Context.IsMainPlayer || !Context.IsMultiplayer)
            return;
        var farmhandIds = Game1.getOnlineFarmers()
            .Where(farmer => farmer.UniqueMultiplayerID != Game1.player.UniqueMultiplayerID)
            .Select(farmer => farmer.UniqueMultiplayerID)
            .ToArray();
        if (farmhandIds.Length == 0)
            return;
        Helper.Multiplayer.SendMessage(
            new CompanionWorkGestureMessage(kind, location.NameOrUniqueName,
                (int)targetTile.X, (int)targetTile.Y),
            "CompanionWorkGesture", new[] { ModManifest.UniqueID }, farmhandIds);
    }

    private void CaptureHostActivity(SButton button)
    {
        if (!Context.IsWorldReady
            || !Context.IsMainPlayer
            || Game1.player == null
            || Game1.activeClickableMenu != null
            || Game1.eventUp)
        {
            return;
        }

        var farmer = Game1.player;
        var location = farmer.currentLocation;
        if (location == null)
            return;

        var targetTile = GetFacingTile(farmer);
        if (button.IsUseToolButton())
        {
            switch (farmer.CurrentTool)
            {
                case WateringCan wateringCan:
                    if (wateringCan.WaterLeft > 0
                        && location.terrainFeatures.TryGetValue(targetTile, out var wateringFeature)
                        && wateringFeature is HoeDirt dirt
                        && dirt.state.Value != 1)
                    {
                        _companionValidWateringActions++;
                        if (_companionValidWateringActions >= 5)
                        {
                            _companionValidWateringActions -= 5;
                            AddHostActivity("farming", "浇地", 5);
                        }
                    }
                    return;
                case Axe:
                    // Wild trees use Tree; fruit trees use FruitTree and are intentionally ignored.
                    if (location.terrainFeatures.TryGetValue(targetTile, out var axeFeature)
                        && axeFeature is Tree)
                    {
                        AddHostActivity("gathering", "砍树");
                        BroadcastCompanionWorkGesture("chop", location, targetTile);
                    }
                    return;
                case Pickaxe:
                    if (IsMineableTarget(location, targetTile))
                    {
                        AddHostActivity("mining", "敲石头挖矿");
                        BroadcastCompanionWorkGesture("mine", location, targetTile);
                    }
                    return;
                case FishingRod:
                    var fishingRod = (FishingRod)farmer.CurrentTool;
                    if (IsBeginningFishingCast(fishingRod))
                    {
                        AddHostActivity("fishing", "钓鱼");
                        BroadcastCompanionWorkGesture("fish", location, targetTile);
                    }
                    return;
                case MeleeWeapon:
                    if (location.characters.OfType<Monster>().Any(monster =>
                        Math.Abs(monster.TilePoint.X - farmer.TilePoint.X) <= 3
                        && Math.Abs(monster.TilePoint.Y - farmer.TilePoint.Y) <= 3))
                    {
                        AddHostActivity("combat", "打怪");
                    }
                    return;
                case Hoe:
                    if (location.doesTileHaveProperty((int)targetTile.X, (int)targetTile.Y, "Diggable", "Back") != null)
                        AddHostActivity("farming", "翻地");
                    return;
                case MilkPail:
                case Shears:
                    AddHostActivity("animals", "照料动物");
                    return;
            }
        }

        if (!button.IsActionButton())
            return;

        if (farmer.CurrentItem?.HasContextTag("category_seeds") == true)
        {
            AddHostActivity("farming", "播种");
            return;
        }

        if (location.terrainFeatures.TryGetValue(targetTile, out var feature)
            && feature is HoeDirt cropDirt
            && cropDirt.crop != null
            && cropDirt.readyForHarvest())
        {
            AddHostActivity("farming", "收菜");
            return;
        }

        if (location.objects.TryGetValue(targetTile, out var targetObject))
        {
            if (targetObject.bigCraftable.Value && targetObject is not Chest)
            {
                AddHostActivity("artisan", "加工农产品");
                return;
            }
            if (!targetObject.bigCraftable.Value
                && targetObject is not Chest
                && targetObject.Category is -79 or -80 or -81)
            {
                AddHostActivity("gathering", "野外采集");
                return;
            }
        }

        if (HasFarmAnimalAt(location, targetTile))
            AddHostActivity("animals", "照料动物");
    }

    private static bool IsBeginningFishingCast(FishingRod rod)
    {
        return !rod.isFishing
            && !rod.isNibbling
            && !rod.pullingOutOfWater
            && !rod.fishCaught
            && !rod.hit
            && !rod.showingTreasure
            && !rod.castedButBobberStillInAir;
    }

    private static bool IsMineableTarget(GameLocation location, Vector2 tile)
    {
        if (location.objects.TryGetValue(tile, out var obj) && obj is not Chest)
            return true;
        return location.resourceClumps.Any(clump =>
            tile.X >= clump.Tile.X && tile.X < clump.Tile.X + clump.width.Value
            && tile.Y >= clump.Tile.Y && tile.Y < clump.Tile.Y + clump.height.Value);
    }

    private static bool HasFarmAnimalAt(GameLocation location, Vector2 tile)
    {
        IEnumerable<FarmAnimal>? animals = location switch
        {
            Farm farm => farm.animals.Values,
            AnimalHouse animalHouse => animalHouse.animals.Values,
            _ => null
        };
        return animals?.Any(animal =>
            Math.Abs(animal.TilePoint.X - tile.X) <= 1
            && Math.Abs(animal.TilePoint.Y - tile.Y) <= 1) == true;
    }

    private void AddHostActivity(string category, string label, int actionCount = 1)
    {
        _companionEvents.Add("player_activity", new
        {
            category,
            label,
            actionCount = Math.Max(1, actionCount),
            gameTime = Game1.timeOfDay,
            location = Game1.player.currentLocation?.NameOrUniqueName
        }, Game1.player);
    }

    private void ClearMovementState()
    {
        _pathQueue = null;
        _pathTickCooldown = 0;
        _waitingForMove = false;
        _companionFollower?.NotifyMovementCleared();
    }

    private void CenterViewportOnFarmer(Farmer farmer)
    {
        var loc = farmer.currentLocation;
        int viewW = Game1.viewport.Width;
        int viewH = Game1.viewport.Height;
        int maxX = Math.Max(0, loc.Map.DisplayWidth - viewW);
        int maxY = Math.Max(0, loc.Map.DisplayHeight - viewH);
        int vx = (int)farmer.Position.X - viewW / 2;
        int vy = (int)farmer.Position.Y - viewH / 2;

        Game1.viewport.X = Math.Max(0, Math.Min(maxX, vx));
        Game1.viewport.Y = Math.Max(0, Math.Min(maxY, vy));
    }

    private void EnqueueAlert(string type, string message, string severity = "info", string source = "bridge")
    {
        if (string.IsNullOrWhiteSpace(message))
            return;

        var now = DateTime.UtcNow;
        var key = $"{type}:{message}";

        lock (_alertLock)
        {
            if (_lastAlertTimes.TryGetValue(key, out var last) && (now - last).TotalSeconds < 4)
                return;
            _lastAlertTimes[key] = now;

            _alertQueue.Enqueue(new Dictionary<string, object?>
            {
                ["timeUtc"] = now.ToString("O"),
                ["type"] = type,
                ["severity"] = severity,
                ["source"] = source,
                ["message"] = message
            });

            while (_alertQueue.Count > 100)
                _alertQueue.Dequeue();

            foreach (var stale in _lastAlertTimes.Where(p => (now - p.Value).TotalMinutes > 5).Select(p => p.Key).ToList())
                _lastAlertTimes.Remove(stale);
        }
    }

    private void CaptureAlerts()
    {
        var farmer = Game1.player;
        if (farmer == null)
            return;

        if (Game1.hudMessages != null)
        {
            foreach (var hud in Game1.hudMessages)
            {
                var text = hud.message;
                if (!string.IsNullOrWhiteSpace(text))
                    EnqueueAlert("hud", text, "info", "hud");
            }
        }

        bool staminaLow = farmer.MaxStamina > 0 && farmer.Stamina / farmer.MaxStamina < 0.15f;
        if (staminaLow && !_lastStaminaLow)
            EnqueueAlert("stamina_low", $"Stamina low: {farmer.Stamina:0}/{farmer.MaxStamina:0}", "warning", "state");
        else if (!staminaLow && _lastStaminaLow)
            EnqueueAlert("stamina_ok", $"Stamina recovered: {farmer.Stamina:0}/{farmer.MaxStamina:0}", "info", "state");
        _lastStaminaLow = staminaLow;

        var wateringCan = farmer.Items.OfType<WateringCan>().FirstOrDefault();
        bool waterEmpty = wateringCan != null && wateringCan.WaterLeft <= 0;
        if (waterEmpty && !_lastWaterEmpty)
            EnqueueAlert("water_empty", "Watering can is empty", "warning", "state");
        else if (!waterEmpty && _lastWaterEmpty)
            EnqueueAlert("water_refilled", "Watering can has water", "info", "state");
        _lastWaterEmpty = waterEmpty;

        int usedSlots = farmer.Items.Count(item => item != null);
        bool inventoryFull = usedSlots >= farmer.MaxItems;
        if (inventoryFull && !_lastInventoryFull)
            EnqueueAlert("inventory_full", $"Inventory full: {usedSlots}/{farmer.MaxItems}", "warning", "state");
        else if (!inventoryFull && _lastInventoryFull)
            EnqueueAlert("inventory_space", $"Inventory has space: {usedSlots}/{farmer.MaxItems}", "info", "state");
        _lastInventoryFull = inventoryFull;

        CaptureMenuAlerts();
        CaptureEventAlerts();
    }

    private void CaptureMenuAlerts()
    {
        var menu = Game1.activeClickableMenu;
        string? menuType = menu?.GetType().Name;
        string? menuText = null;

        if (menu is DialogueBox dialogue)
        {
            try { menuText = dialogue.getCurrentString(); } catch { }
        }
        else if (menu != null)
        {
            menuText = menuType;
        }

        if (menuType != _lastMenuType)
        {
            if (menuType == null)
                EnqueueAlert("menu_closed", "Menu closed", "info", "menu");
            else
                EnqueueAlert("menu_opened", $"Menu opened: {menuType}", "info", "menu");
            _lastMenuType = menuType;
            _lastMenuText = null;
        }

        if (!string.IsNullOrWhiteSpace(menuText) && menuText != _lastMenuText)
        {
            EnqueueAlert("menu_text", menuText, "info", "menu");
            _lastMenuText = menuText;
        }
    }

    private void CaptureEventAlerts()
    {
        var ev = Game1.currentLocation?.currentEvent;
        string? eventId = ev?.id;
        string? eventText = null;

        if (ev != null && Game1.activeClickableMenu is DialogueBox dialogue)
        {
            try { eventText = dialogue.getCurrentString(); } catch { }
        }

        if (eventId != _lastEventId)
        {
            if (eventId == null)
                EnqueueAlert("event_ended", "Event ended", "info", "event");
            else
                EnqueueAlert("event_started", $"Event started: {eventId}", "info", "event");
            _lastEventId = eventId;
            _lastEventText = null;
        }

        if (!string.IsNullOrWhiteSpace(eventText) && eventText != _lastEventText)
        {
            EnqueueAlert("event_text", eventText, "info", "event");
            _lastEventText = eventText;
        }
    }

    private void OnUpdateTicked(object? sender, UpdateTickedEventArgs e)
    {
        _chatHud?.Update();

        // Drain main-thread action queue
        lock (_queueLock)
        {
            while (_mainThreadQueue.Count > 0)
            {
                try { _mainThreadQueue.Dequeue().Invoke(); }
                catch (Exception ex) { Monitor.Log($"Queued action error: {ex}", LogLevel.Error); }
            }
        }

        // Freeze time if paused
        if (_timeFrozen && Context.IsWorldReady)
            Game1.timeOfDay = _frozenTime;

        _prairieKingBot.Update(Monitor);

        if (Context.IsWorldReady && Game1.player != null)
        {
            GameTime time = Game1.currentGameTime;
            _mermaidBot.Update(time);

            if (Game1.currentSeason.Equals("spring", StringComparison.OrdinalIgnoreCase))
            {
                if (Game1.dayOfMonth == 13)
                    _eggHuntBot.Update(time);
                else if (Game1.dayOfMonth == 24)
                    _flowerDanceBot.Update(time);
            }
            else if (Game1.currentSeason.Equals("summer", StringComparison.OrdinalIgnoreCase) && Game1.dayOfMonth == 11)
            {
                _luauBot.Update(time);
            }
            else if (Game1.currentSeason.Equals("fall", StringComparison.OrdinalIgnoreCase))
            {
                if (Game1.dayOfMonth == 16)
                    _spinningWheelBot.Update(time);
                else if (Game1.dayOfMonth == 27)
                    _spiritsEveBot.Update(time);
            }
            else if (Game1.currentSeason.Equals("winter", StringComparison.OrdinalIgnoreCase) && Game1.dayOfMonth == 25)
            {
                _winterStarBot.Update(time);
            }

            CaptureAlerts();
            RunCompanionEventMenus();
            AutoSkipCompanionEvent();
            if (_companionFestivalJoinPending && Game1.isFestival())
            {
                _companionFestivalJoinPending = false;
                _companionFollower?.ResumeAutomatic();
            }
            AutoSleepCompanion();
            AutoConfirmCompanionMorning();
            AutoOrganizeCompanionInventory(e);

            bool pathBusy = _pathQueue != null && _pathQueue.Count > 0;
            bool manualBusy = (_commandQueue != null && _commandQueue.Count > 0)
                || _waitingForMove || _waitingForBite;
            _companionWorkmate?.Update(
                pathBusy,
                manualBusy,
                FindPath,
                path =>
                {
                    _pathQueue = path;
                    _pathTickCooldown = 0;
                },
                () =>
                {
                    _pathQueue = null;
                    _pathTickCooldown = 0;
                },
                enabled => TrySetFishbotAutomation(enabled, out _),
                ShowCompanionEmote);

            // Re-plan roughly six times per second so distance-based following
            // responds without a separate same-map delay while avoiding per-tick pathfinding.
            if (e.IsMultipleOf(10) && _companionFollower != null
                && _companionWorkmate?.ControlsMovement != true)
            {
                bool movementBusy = (_pathQueue != null && _pathQueue.Count > 0)
                    || (_commandQueue != null && _commandQueue.Count > 0)
                    || _waitingForMove;
                _companionFollower.Update(
                    movementBusy,
                    FindPath,
                    path =>
                    {
                        _pathQueue = path;
                        _pathTickCooldown = 0;
                    },
                    () =>
                    {
                        _pathQueue = null;
                        _pathTickCooldown = 0;
                    },
                    (location, tile) =>
                    {
                        var local = Game1.player;
                        if (local.currentLocation != location)
                            return;
                        local.Position = new Vector2(tile.X, tile.Y) * Game1.tileSize;
                        CenterViewportOnFarmer(local);
                    });
            }
        }

        // Process pathfinding movement
        if (_pathQueue != null && _pathQueue.Count > 0 && Context.IsWorldReady)
        {
            if (_pathTickCooldown > 0)
            {
                _pathTickCooldown--;
                return;
            }

            var next = _pathQueue.Peek();
            var farmer = Game1.player;
            // Farmer.Position is the sprite origin, while TilePoint is derived from
            // the standing pixel. Moving to the tile's +32 center leaves the
            // standing point half a tile too far and can make tool swings miss.
            var target = new Vector2(next.X * Game1.tileSize, next.Y * Game1.tileSize);
            var diff = target - farmer.Position;

            if (diff.Length() < 6f)
            {
                _pathQueue.Dequeue();
                _pathTickCooldown = 0;
                if (_pathQueue.Count == 0)
                    _companionFollower?.NotifyMovementCleared();
            }
            else
            {
                // Set facing direction
                if (Math.Abs(diff.X) > Math.Abs(diff.Y))
                    farmer.FacingDirection = diff.X > 0 ? 1 : 3;
                else
                    farmer.FacingDirection = diff.Y > 0 ? 2 : 0;

                float speed = farmer.getMovementSpeed();
                if (_companionWorkmate?.ControlsMovement == true)
                {
                    speed *= _companionWorkmate.MovementSpeedMultiplier;
                }
                else if (_companionFollower?.OwnsMovement == true)
                {
                    speed *= _companionFollower.MovementSpeedMultiplier;
                }
                if (diff.Length() < speed)
                    farmer.Position = target;
                else
                {
                    diff.Normalize();
                    farmer.Position += diff * speed;
                }
            }
        }

        // Process command queue
        if (_commandQueue != null && _commandQueue.Count > 0 && Context.IsWorldReady)
        {
            // Wait for delay between commands
            if (_commandDelay > 0)
            {
                _commandDelay--;
                return;
            }

            // Wait for move to complete before next command
            if (_waitingForMove)
            {
                if (_pathQueue != null && _pathQueue.Count > 0)
                    return; // still walking
                _waitingForMove = false;
                _commandDelay = 5; // small gap after arriving
                return;
            }

            // Wait for fish bite
            if (_waitingForBite)
            {
                _biteTimeout--;
                if (_biteTimeout <= 0)
                {
                    _waitingForBite = false;
                    _commandResults.Add(new { ok = false, action = "wait_for_bite", error = "Timed out waiting for bite" });
                    // Don't abort queue - let next commands handle it
                }
                else if (Game1.player.CurrentTool is FishingRod fishRod && fishRod.isNibbling)
                {
                    _waitingForBite = false;
                    _commandResults.Add(new { ok = true, action = "wait_for_bite", message = "Fish is biting!" });
                    _commandDelay = 2; // tiny delay before reeling
                }
                else
                    return; // keep waiting
                return;
            }

            var cmd = _commandQueue.Dequeue();
            var action = cmd.ContainsKey("action") && cmd["action"] is JsonElement ae
                ? ae.GetString() ?? "" : "";

            try
            {
                switch (action)
                {
                    case "move":
                    {
                        var x = cmd.ContainsKey("x") && cmd["x"] is JsonElement xe ? xe.GetInt32() : 0;
                        var y = cmd.ContainsKey("y") && cmd["y"] is JsonElement ye ? ye.GetInt32() : 0;
                        var farmer = Game1.player;
                        var path = FindPath(farmer.currentLocation, farmer.TilePoint, new Point(x, y));
                        _pathQueue = path ?? new Queue<Point>(new[] { new Point(x, y) });
                        _pathTickCooldown = 0;
                        _waitingForMove = true;
                        _commandResults.Add(new { ok = true, action = "move", x, y });
                        break;
                    }
                    case "face":
                    {
                        var dir = cmd.ContainsKey("direction") && cmd["direction"] is JsonElement de ? de.GetInt32() : 2;
                        Game1.player.FacingDirection = dir;
                        _commandResults.Add(new { ok = true, action = "face", direction = dir });
                        _commandDelay = 3;
                        break;
                    }
                    case "select":
                    {
                        var name = cmd.ContainsKey("name") && cmd["name"] is JsonElement ne ? ne.GetString() ?? "" : "";
                        var farmer = Game1.player;
                        var idx = -1;
                        for (int i = 0; i < farmer.Items.Count; i++)
                        {
                            if (farmer.Items[i] != null && farmer.Items[i].Name.Equals(name, StringComparison.OrdinalIgnoreCase))
                            { idx = i; break; }
                        }
                        if (idx >= 0)
                        {
                            farmer.CurrentToolIndex = idx;
                            _commandResults.Add(new { ok = true, action = "select", name, slot = idx });
                        }
                        else
                            _commandResults.Add(new { ok = false, action = "select", error = $"Item '{name}' not found" });
                        _commandDelay = 3;
                        break;
                    }
                    case "use":
                    {
                        var farmer = Game1.player;
                        var item = farmer.CurrentItem;
                        if (item is Tool)
                        {
                            farmer.BeginUsingTool();
                            _commandResults.Add(new { ok = true, action = "use", item = item.Name });
                        }
                        else if (item is StardewValley.Object obj)
                        {
                            var facingTile = GetFacingTile(farmer);
                            int px = (int)facingTile.X * 64;
                            int py = (int)facingTile.Y * 64;
                            bool placed = obj.placementAction(farmer.currentLocation, px, py, farmer);
                            if (placed)
                            {
                                farmer.reduceActiveItemByOne();
                                _commandResults.Add(new { ok = true, action = "placed", item = item.Name });
                            }
                            else
                                _commandResults.Add(new { ok = false, action = "use", error = $"Cannot use '{item.Name}' here" });
                        }
                        else
                            _commandResults.Add(new { ok = false, action = "use", error = "No usable item" });
                        _commandDelay = 15; // tool animation time
                        break;
                    }
                    case "interact":
                    {
                        var farmer = Game1.player;
                        var facingTile = GetFacingTile(farmer);
                        var acted = farmer.currentLocation.checkAction(
                            new Location((int)facingTile.X, (int)facingTile.Y), Game1.viewport, farmer);
                        _commandResults.Add(new { ok = true, action = "interact", triggered = acted });
                        _commandDelay = 10;
                        break;
                    }
                    case "wait":
                    {
                        var ticks = cmd.ContainsKey("ticks") && cmd["ticks"] is JsonElement te ? te.GetInt32() : 60;
                        _commandResults.Add(new { ok = true, action = "wait", ticks });
                        _commandDelay = ticks;
                        break;
                    }
                    case "warp":
                    {
                        var loc = cmd.ContainsKey("location") && cmd["location"] is JsonElement le ? le.GetString() ?? "" : "";
                        var wx = cmd.ContainsKey("x") && cmd["x"] is JsonElement wxe ? wxe.GetInt32() : 10;
                        var wy = cmd.ContainsKey("y") && cmd["y"] is JsonElement wye ? wye.GetInt32() : 10;
                        Game1.warpFarmer(loc, wx, wy, false);
                        _commandResults.Add(new { ok = true, action = "warp", location = loc, x = wx, y = wy });
                        _commandDelay = 30; // wait for warp to complete
                        break;
                    }
                    case "wait_for_bite":
                    {
                        var timeout = cmd.ContainsKey("timeout") && cmd["timeout"] is JsonElement to ? to.GetInt32() : 1800;
                        _waitingForBite = true;
                        _biteTimeout = timeout;
                        break;
                    }
                    case "key":
                    {
                        var keyName = cmd.ContainsKey("key") && cmd["key"] is JsonElement ke ? ke.GetString() ?? "confirm" : "confirm";
                        switch (keyName.ToLower())
                        {
                            case "confirm": case "action":
                                Game1.pressActionButton(Game1.input.GetKeyboardState(), Game1.input.GetMouseState(), Game1.input.GetGamePadState());
                                break;
                            case "skip": case "escape":
                                if (Game1.activeClickableMenu != null)
                                    Game1.activeClickableMenu.receiveKeyPress(Keys.Escape);
                                else
                                    Game1.activeClickableMenu?.exitThisMenu();
                                break;
                        }
                        _commandResults.Add(new { ok = true, action = "key", key = keyName });
                        _commandDelay = 10;
                        break;
                    }
                    default:
                        _commandResults.Add(new { ok = false, action, error = "Unknown action" });
                        break;
                }
            }
            catch (Exception ex)
            {
                _commandResults.Add(new { ok = false, action, error = ex.Message });
            }

            // All commands done? Return results
            if (_commandQueue.Count == 0)
            {
                _commandQueueTcs?.TrySetResult(new
                {
                    ok = true,
                    executed = _commandResults.Count,
                    results = _commandResults.ToArray()
                });
                _commandQueue = null;
            }
        }
    }

    private void AutoSkipCompanionEvent()
    {
        if (_modConfig?.CompanionAutoSkipEvents != true
            || _modConfig?.CompanionEventRunnerEnabled == true
            || Game1.player == null
            || Game1.MasterPlayer == null
            || Game1.player.UniqueMultiplayerID == Game1.MasterPlayer.UniqueMultiplayerID)
            return;

        var currentEvent = Game1.player.currentLocation?.currentEvent;
        if (currentEvent == null)
        {
            _lastAutoSkippedEventId = null;
            return;
        }
        if (!currentEvent.skippable || currentEvent.id == _lastAutoSkippedEventId)
            return;

        _lastAutoSkippedEventId = currentEvent.id;
        currentEvent.skipEvent();
        Monitor.Log($"Companion auto-skipped event {currentEvent.id}", LogLevel.Info);
    }

    private bool IsLocalCompanionFarmhand()
    {
        return Context.IsWorldReady
            && Game1.player != null
            && Game1.MasterPlayer != null
            && Game1.player.UniqueMultiplayerID != Game1.MasterPlayer.UniqueMultiplayerID
            && _modConfig?.CyberbossCompanionMode == true;
    }

    private void RunCompanionEventMenus()
    {
        if (_modConfig?.CompanionEventRunnerEnabled != true || !IsLocalCompanionFarmhand())
            return;

        var menu = Game1.activeClickableMenu;
        var currentEvent = Game1.player.currentLocation?.currentEvent;
        var currentEventId = currentEvent?.id;

        if (_companionDialogueTranscript.Count > 0
            && !string.IsNullOrWhiteSpace(currentEventId)
            && !string.IsNullOrWhiteSpace(_companionDialogueEventId)
            && !string.Equals(currentEventId, _companionDialogueEventId, StringComparison.Ordinal))
        {
            FlushCompanionDialogueTranscript("event_changed");
        }

        if (menu is LevelUpMenu levelUpMenu && !levelUpMenu.isProfessionChooser)
        {
            _companionTranscriptClosedAtUtc = null;
            if (DateTime.UtcNow >= _companionNextMenuActionAtUtc)
            {
                _lastCompanionLevelUpMenu = levelUpMenu;
                levelUpMenu.receiveKeyPress(Keys.Escape);
                _companionNextMenuActionAtUtc = DateTime.UtcNow.AddMilliseconds(600);
            }
            return;
        }
        if (_lastCompanionLevelUpMenu != null && Game1.player != null)
        {
            _companionEvents.Add("companion_levelup_closed", new
            {
                menu = _lastCompanionLevelUpMenu.GetType().Name,
                closed = true
            }, Game1.player);
        }
        _lastCompanionLevelUpMenu = null;

        if (menu is ItemGrabMenu itemGrabMenu && itemGrabMenu.source != ItemGrabMenu.source_chest)
        {
            _companionTranscriptClosedAtUtc = null;
            var pending = GetItemGrabPendingItems(itemGrabMenu);
            var heldItem = itemGrabMenu.heldItem;
            var now = DateTime.UtcNow;

            if (pending.Count == 0 && heldItem == null)
            {
                ResetCompanionInventoryRequest();
                if (now >= _companionNextMenuActionAtUtc)
                {
                    if (!TryClickMenuButton(itemGrabMenu, "okButton"))
                        itemGrabMenu.receiveKeyPress(Keys.Enter);
                    _companionNextMenuActionAtUtc = now.AddMilliseconds(600);
                }
                return;
            }

            var nextPending = pending.FirstOrDefault();
            if (heldItem == null && nextPending.Item != null
                && Game1.player.couldInventoryAcceptThisItem(nextPending.Item)
                && now >= _companionNextMenuActionAtUtc)
            {
                TryClickItemGrabSource(itemGrabMenu, nextPending.Index);
                _companionNextMenuActionAtUtc = now.AddMilliseconds(600);
                ResetCompanionInventoryRequest();
                return;
            }

            var fingerprint = BuildMenuFingerprint(itemGrabMenu);
            bool fingerprintChanged = !string.Equals(
                fingerprint, _companionInventoryFingerprint, StringComparison.Ordinal);
            if (fingerprintChanged)
            {
                _companionInventoryFingerprint = fingerprint;
                _companionInventoryObservedAtUtc = now;
                _companionInventoryLastEmittedAtUtc = DateTime.MinValue;
            }
            bool firstEmissionDue = _companionInventoryLastEmittedAtUtc == DateTime.MinValue
                && now - _companionInventoryObservedAtUtc >= TimeSpan.FromMilliseconds(750);
            bool retryDue = _companionInventoryLastEmittedAtUtc != DateTime.MinValue
                && now - _companionInventoryLastEmittedAtUtc >= TimeSpan.FromSeconds(30);
            if (firstEmissionDue || retryDue)
            {
                _companionInventoryLastEmittedAtUtc = now;
                _companionEvents.Add("companion_inventory_required", new
                {
                    fingerprint,
                    retry = retryDue,
                    source = GetItemGrabSourceName(itemGrabMenu.source),
                    pending = pending.Select(item => CreateCompanionInventorySnapshot(
                        item.Index, item.Item, Game1.player)).ToArray(),
                    held = heldItem == null ? null : CreateCompanionInventorySnapshot(
                        -1, heldItem, Game1.player),
                    inventory = Game1.player.Items.Select((item, index) => item == null
                        ? null
                        : CreateCompanionInventorySnapshot(index, item, Game1.player))
                        .Where(item => item != null)
                        .ToArray()
                }, Game1.player);
            }
            return;
        }
        ResetCompanionInventoryRequest();

        if (menu is ShippingMenu)
        {
            _companionTranscriptClosedAtUtc = null;
            if (_modConfig?.CompanionAutoCloseShippingMenu == true
                && DateTime.UtcNow >= _companionNextMenuActionAtUtc)
            {
                _lastCompanionShippingMenu = menu;
                var closed = TryClickMenuButton(menu, "okButton");
                if (!closed)
                    menu.receiveKeyPress(Keys.Enter);
                _companionNextMenuActionAtUtc = DateTime.UtcNow.AddMilliseconds(600);
            }
            return;
        }
        if (_lastCompanionShippingMenu != null && Game1.player != null)
        {
            _companionEvents.Add("companion_shipping_closed", new
            {
                menu = _lastCompanionShippingMenu.GetType().Name,
                closed = true
            }, Game1.player);
        }
        _lastCompanionShippingMenu = null;

        if (menu is DialogueBox dialogueBox)
        {
            _companionTranscriptClosedAtUtc = null;
            var dialogue = "";
            try { dialogue = dialogueBox.getCurrentString() ?? ""; } catch { }
            dialogue = dialogue.Trim();
            if (!string.IsNullOrWhiteSpace(dialogue)
                && !string.Equals(dialogue, _companionDialogueLastText, StringComparison.Ordinal))
            {
                _companionDialogueTranscript.Add(dialogue);
                _companionDialogueLastText = dialogue;
            }
            _companionDialogueEventId ??= string.IsNullOrWhiteSpace(currentEventId)
                ? "dialogue"
                : currentEventId;

            var responses = GetDialogueResponses(dialogueBox);
            if (responses.Count > 0)
            {
                var fingerprint = BuildMenuFingerprint(dialogueBox);
                var now = DateTime.UtcNow;
                bool hostConfirmedSleep = IsHostSleepConfirmed();
                bool itemGrabOffer = IsCompanionItemOfferDialogue(dialogueBox, dialogue, responses);
                int yesIndex = responses
                    .Select((response, index) => new { response, index })
                    .Where(item => string.Equals(item.response.responseKey, "Yes", StringComparison.OrdinalIgnoreCase))
                    .Select(item => item.index)
                    .DefaultIfEmpty(-1)
                    .First();

                if ((hostConfirmedSleep || itemGrabOffer)
                    && yesIndex >= 0
                    && now >= _companionNextMenuActionAtUtc)
                {
                    TryChooseDialogueResponse(dialogueBox, yesIndex, out _, out _);
                    if (_companionDialogueTranscript.Count > 0
                        && string.Equals(_companionDialogueTranscript[^1], dialogue, StringComparison.Ordinal))
                    {
                        _companionDialogueTranscript.RemoveAt(_companionDialogueTranscript.Count - 1);
                        _companionDialogueLastText = _companionDialogueTranscript.LastOrDefault();
                        if (_companionDialogueTranscript.Count == 0)
                            _companionDialogueEventId = null;
                    }
                    _companionNextMenuActionAtUtc = now.AddMilliseconds(600);
                    _companionChoiceFingerprint = null;
                    _companionChoiceObservedAtUtc = DateTime.MinValue;
                    _companionChoiceLastEmittedAtUtc = DateTime.MinValue;
                    return;
                }

                bool fingerprintChanged = !string.Equals(
                    fingerprint, _companionChoiceFingerprint, StringComparison.Ordinal);
                if (fingerprintChanged)
                {
                    _companionChoiceFingerprint = fingerprint;
                    _companionChoiceObservedAtUtc = now;
                    _companionChoiceLastEmittedAtUtc = DateTime.MinValue;
                }

                bool firstEmissionDue = _companionChoiceLastEmittedAtUtc == DateTime.MinValue
                    && now - _companionChoiceObservedAtUtc >= TimeSpan.FromMilliseconds(750);
                if (firstEmissionDue)
                {
                    _companionChoiceLastEmittedAtUtc = now;
                    _companionEvents.Add("companion_choice_required", new
                    {
                        fingerprint,
                        retry = false,
                        eventId = _companionDialogueEventId,
                        location = Game1.player.currentLocation?.NameOrUniqueName,
                        transcript = _companionDialogueTranscript.ToArray(),
                        responses = responses.Select((response, index) => new
                        {
                            index,
                            key = response.responseKey,
                            text = response.responseText
                        }).ToArray()
                    }, Game1.player);
                }
                return;
            }

            _companionChoiceFingerprint = null;
            _companionChoiceObservedAtUtc = DateTime.MinValue;
            _companionChoiceLastEmittedAtUtc = DateTime.MinValue;
            if (DateTime.UtcNow >= _companionNextMenuActionAtUtc)
            {
                dialogueBox.receiveLeftClick(0, 0);
                _companionNextMenuActionAtUtc = DateTime.UtcNow.AddMilliseconds(600);
            }
            return;
        }

        _companionChoiceFingerprint = null;
        _companionChoiceObservedAtUtc = DateTime.MinValue;
        _companionChoiceLastEmittedAtUtc = DateTime.MinValue;
        if (_companionDialogueTranscript.Count == 0)
        {
            _companionTranscriptClosedAtUtc = null;
            return;
        }
        if (currentEvent != null)
        {
            _companionTranscriptClosedAtUtc = null;
            return;
        }

        _companionTranscriptClosedAtUtc ??= DateTime.UtcNow;
        if (DateTime.UtcNow - _companionTranscriptClosedAtUtc.Value >= TimeSpan.FromMilliseconds(900))
            FlushCompanionDialogueTranscript("completed");
    }

    private void FlushCompanionDialogueTranscript(string outcome)
    {
        if (_companionDialogueTranscript.Count > 0 && Game1.player != null)
        {
            _companionEvents.Add("companion_event_transcript", new
            {
                eventId = _companionDialogueEventId,
                location = Game1.player.currentLocation?.NameOrUniqueName,
                outcome,
                transcript = _companionDialogueTranscript.ToArray()
            }, Game1.player);
        }
        _companionDialogueTranscript.Clear();
        _companionDialogueLastText = null;
        _companionDialogueEventId = null;
        _companionChoiceFingerprint = null;
        _companionChoiceObservedAtUtc = DateTime.MinValue;
        _companionChoiceLastEmittedAtUtc = DateTime.MinValue;
        _companionTranscriptClosedAtUtc = null;
    }

    private void ResetCompanionEventRunner()
    {
        _companionDialogueTranscript.Clear();
        _companionDialogueLastText = null;
        _companionDialogueEventId = null;
        _companionChoiceFingerprint = null;
        _companionChoiceObservedAtUtc = DateTime.MinValue;
        _companionChoiceLastEmittedAtUtc = DateTime.MinValue;
        ResetCompanionInventoryRequest();
        _lastCompanionLevelUpMenu = null;
        _lastCompanionShippingMenu = null;
        _companionNextMenuActionAtUtc = DateTime.MinValue;
        _companionTranscriptClosedAtUtc = null;
    }

    private void ResetCompanionInventoryRequest()
    {
        _companionInventoryFingerprint = null;
        _companionInventoryObservedAtUtc = DateTime.MinValue;
        _companionInventoryLastEmittedAtUtc = DateTime.MinValue;
    }

    private static List<(int Index, Item Item)> GetItemGrabPendingItems(ItemGrabMenu menu)
    {
        return menu.ItemsToGrabMenu.actualInventory
            .Select((item, index) => new { item, index })
            .Where(entry => entry.item != null)
            .Select(entry => (entry.index, entry.item!))
            .ToList();
    }

    private static CompanionInventoryItemSnapshot CreateCompanionInventorySnapshot(
        int index, Item item, Farmer farmer)
    {
        int salePrice = 0;
        try { salePrice = item.sellToStorePrice(farmer.UniqueMultiplayerID) * item.Stack; } catch { }
        bool canTrash = false;
        bool canShip = false;
        try { canTrash = item.canBeTrashed(); } catch { }
        try { canShip = item.canBeShipped(); } catch { }
        return new CompanionInventoryItemSnapshot(index, item.QualifiedItemId, item.DisplayName,
            item.Stack, item.Quality, item.Category, canTrash, canShip, salePrice);
    }

    private static string GetItemGrabSourceName(int source)
    {
        return source switch
        {
            ItemGrabMenu.source_chest => "chest",
            ItemGrabMenu.source_gift => "gift",
            ItemGrabMenu.source_fishingChest => "fishing_chest",
            ItemGrabMenu.source_overflow => "overflow",
            _ => "none"
        };
    }

    private static bool TryClickItemGrabSource(ItemGrabMenu menu, int index)
    {
        if (index < 0 || index >= menu.ItemsToGrabMenu.inventory.Count)
            return false;
        var component = menu.ItemsToGrabMenu.inventory[index];
        menu.receiveLeftClick(component.bounds.Center.X, component.bounds.Center.Y);
        return true;
    }

    private static bool TryClickMenuButton(IClickableMenu menu, string fieldName)
    {
        var field = menu.GetType().GetField(fieldName,
            BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance);
        if (field?.GetValue(menu) is not ClickableComponent component || !component.visible)
            return false;
        menu.receiveLeftClick(component.bounds.Center.X, component.bounds.Center.Y);
        return true;
    }

    private static int GetSleepReadyCount()
    {
        try { return Game1.netReady.GetNumberReady("sleep"); }
        catch { return 0; }
    }

    private static bool IsHostSleepConfirmed()
    {
        return Game1.MasterPlayer?.isInBed.Value == true && GetSleepReadyCount() > 0;
    }

    private void AutoSleepCompanion()
    {
        int earliestTime = Math.Clamp(_modConfig?.CompanionAutoSleepEarliestTime ?? 2200, 600, 2600);
        if (_modConfig?.CompanionAutoSleep != true
            || _companionSleepScheduled
            || IsFestivalJoinOrActive()
            || Game1.player == null
            || Game1.MasterPlayer == null
            || Game1.player.UniqueMultiplayerID == Game1.MasterPlayer.UniqueMultiplayerID
            || Game1.player.isInBed.Value)
            return;

        bool hostIsInBed = Game1.MasterPlayer.isInBed.Value;
        if (!hostIsInBed)
        {
            _companionObservedHostAwakeThisDay = true;
            return;
        }

        if (!IsHostSleepConfirmed())
            return;

        // A freshly loaded morning can briefly retain yesterday's in-bed flag.
        // Follow an early bedtime only after this companion has observed the host
        // awake during the current day. The configured time remains a fallback
        // for late-night saves which connected after the host had already slept.
        if (!_companionObservedHostAwakeThisDay && Game1.timeOfDay < earliestTime)
            return;

        _companionSleepScheduled = true;
        _companionFollower?.SuspendForManualControl(TimeSpan.FromSeconds(30));
        try
        {
            var result = BeginLocalSleep();
            Monitor.Log($"Companion auto-sleep started: {JsonSerializer.Serialize(result)}", LogLevel.Info);
        }
        catch (Exception ex)
        {
            _companionSleepScheduled = false;
            Monitor.Log($"Companion auto-sleep failed: {ex.Message}", LogLevel.Warn);
        }
    }

    private void AutoConfirmCompanionMorning()
    {
        if (_modConfig?.CompanionAutoConfirmMorning != true
            || Game1.player == null
            || Game1.MasterPlayer == null
            || Game1.player.UniqueMultiplayerID == Game1.MasterPlayer.UniqueMultiplayerID
            || Game1.timeOfDay > 610)
            return;

        var menu = Game1.activeClickableMenu;
        if (menu == null || menu.GetType().Name != "ReadyCheckDialog")
        {
            _lastAutoConfirmedReadyDialog = null;
            return;
        }
        if (ReferenceEquals(menu, _lastAutoConfirmedReadyDialog))
            return;

        _lastAutoConfirmedReadyDialog = menu;
        menu.receiveKeyPress(Keys.Enter);
        Game1.pressActionButton(Game1.input.GetKeyboardState(), Game1.input.GetMouseState(),
            Game1.input.GetGamePadState());
        Monitor.Log("Companion auto-confirmed the morning ready check", LogLevel.Info);
    }

    private static bool IsPortAvailable(int port)
    {
        try
        {
            var tcp = new TcpListener(IPAddress.Loopback, port);
            tcp.Start();
            tcp.Stop();
            return true;
        }
        catch { return false; }
    }

    private void StartServer()
    {
        _cts = new CancellationTokenSource();
        var token = _cts.Token;

        Task.Run(async () =>
        {
            // Auto-detect available port starting from 7842
            _listener = null;
            for (_port = 7842; _port < 7850; _port++)
            {
                try
                {
                    var listener = new HttpListener();
                    listener.Prefixes.Add($"http://localhost:{_port}/");
                    listener.Start();
                    _listener = listener;
                    Monitor.Log($"NagiBridge HTTP server started on port {_port}", LogLevel.Info);
                    break;
                }
                catch
                {
                    Monitor.Log($"Port {_port} unavailable, trying next...", LogLevel.Debug);
                }
            }

            if (_listener == null)
            {
                Monitor.Log("Failed to start HTTP server on any port (7842-7849)", LogLevel.Error);
                return;
            }

            while (!token.IsCancellationRequested)
            {
                try
                {
                    var ctx = await _listener.GetContextAsync().ConfigureAwait(false);
                    _ = Task.Run(() => HandleRequest(ctx), token);
                }
                catch (ObjectDisposedException) { break; }
                catch (Exception ex)
                {
                    Monitor.Log($"Listener error: {ex.Message}", LogLevel.Warn);
                }
            }
        }, token);
    }

    private void HandleRequest(HttpListenerContext ctx)
    {
        var path = ctx.Request.Url?.AbsolutePath ?? "/";
        var method = ctx.Request.HttpMethod;

        try
        {
            object? result;
            if (_companionApiRouter?.TryHandle(path, ctx, out var companionResult) == true)
            {
                result = companionResult;
            }
            else
            {
                result = path switch
                {
                "/status" => HandleStatus(),
                "/move" => HandleMove(ctx),
                "/tool" => HandleTool(ctx),
                "/interact" => HandleInteract(ctx),
                "/chat" => HandleChat(ctx),
                "/emote" => HandleEmote(ctx),
                "/state" => HandleState(),
                "/surroundings" => HandleSurroundings(ctx),
                "/alerts" => HandleAlerts(ctx),
                "/stop" => HandleStop(),
                "/map" => HandleMap(),
                "/buy" => HandleBuy(ctx),
                "/face" => HandleFace(ctx),
                "/select" => HandleSelect(ctx),
                "/use" => HandleUse(ctx),
                "/sleep" => HandleSleep(),
                "/wakeup" => HandleWakeup(),
                "/queue" => HandleQueue(ctx),
                "/key" => HandleKey(ctx),
                "/warp" => HandleWarp(ctx),
                "/position" => HandlePosition(ctx),
                "/pause" => HandlePause(),
                "/resume" => HandleResume(),
                "/give" => HandleGive(ctx),
                "/money" => HandleMoney(ctx),
                "/refill" => HandleRefill(),
                "/heal" => HandleHeal(),
                "/ripen" => HandleRipen(ctx),
                "/sell" => HandleSell(ctx),
                "/harvest" => HandleHarvest(ctx),
                "/store" => HandleStore(ctx),
                "/chest" => HandleChest(ctx),
                "/placechest" => HandlePlaceChest(ctx),
                "/fishbot" => HandleFishbot(ctx),
                "/minigame/state" => HandleMinigameState(),
                "/minigame/bot" => HandleMinigameBot(ctx),
                "/menu" => HandleMenu(),
                "/menu/click" => HandleMenuClick(ctx),
                "/menu/item-grab/resolve" => HandleItemGrabResolve(ctx),
                "/craft" => HandleCraft(ctx),
                "/machines" => HandleMachines(),
                "/animals" => HandleAnimals(),
                "/scan" => HandleScan(),
                "/festival" => HandleFestival(),
                "/festival/interact" => HandleFestivalInteract(ctx),
                "/festival/answer" => HandleFestivalAnswer(ctx),
                "/chat/push" => HandleChatPush(ctx),
                "/chat/history" => HandleChatHistory(),
                _ => throw new InvalidOperationException($"Unknown endpoint: {path}")
                };
            }

            Respond(ctx, 200, result ?? new { ok = true });
        }
        catch (Exception ex)
        {
            Respond(ctx, 400, new { error = ex.Message });
        }
    }

    private static void Respond(HttpListenerContext ctx, int status, object body)
    {
        var json = JsonSerializer.Serialize(body, new JsonSerializerOptions { WriteIndented = false });
        var buf = Encoding.UTF8.GetBytes(json);
        ctx.Response.StatusCode = status;
        ctx.Response.ContentType = "application/json";
        ctx.Response.ContentLength64 = buf.Length;
        ctx.Response.Headers.Add("Access-Control-Allow-Origin", "*");
        ctx.Response.OutputStream.Write(buf, 0, buf.Length);
        ctx.Response.Close();
    }

    private Dictionary<string, object?> ReadJson(HttpListenerContext ctx)
    {
        using var reader = new StreamReader(ctx.Request.InputStream, ctx.Request.ContentEncoding);
        var body = reader.ReadToEnd();
        if (string.IsNullOrWhiteSpace(body))
            return new Dictionary<string, object?>();
        return JsonSerializer.Deserialize<Dictionary<string, object?>>(body) ?? new();
    }

    private T GetParam<T>(Dictionary<string, object?> dict, string key)
    {
        if (!dict.TryGetValue(key, out var val) || val == null)
            throw new InvalidOperationException($"Missing parameter: {key}");

        if (val is JsonElement je)
        {
            if (typeof(T) == typeof(int)) return (T)(object)je.GetInt32();
            if (typeof(T) == typeof(float)) return (T)(object)je.GetSingle();
            if (typeof(T) == typeof(string)) return (T)(object)(je.GetString() ?? "");
            if (typeof(T) == typeof(bool)) return (T)(object)je.GetBoolean();
        }

        return (T)Convert.ChangeType(val, typeof(T));
    }

    private T GetParamOr<T>(Dictionary<string, object?> dict, string key, T defaultValue)
    {
        if (!dict.TryGetValue(key, out var val) || val == null)
            return defaultValue;

        if (val is JsonElement je)
        {
            if (typeof(T) == typeof(int)) return (T)(object)je.GetInt32();
            if (typeof(T) == typeof(float)) return (T)(object)je.GetSingle();
            if (typeof(T) == typeof(string)) return (T)(object)(je.GetString() ?? "");
            if (typeof(T) == typeof(bool)) return (T)(object)je.GetBoolean();
        }

        return (T)Convert.ChangeType(val, typeof(T));
    }

    // --- Handlers ---

    private object HandleStatus()
    {
        return new
        {
            ok = true,
            server = "NagiBridge",
            version = "1.1.0",
            port = _port,
            worldReady = Context.IsWorldReady,
            isMultiplayer = Context.IsMultiplayer
        };
    }

    /// <summary>
    /// POST /move  { "x": 10, "y": 15 }
    /// Walks to tile (x, y) using simple straight-line pathfinding.
    /// </summary>
    private object HandleMove(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var tx = GetParam<int>(p, "x");
        var ty = GetParam<int>(p, "y");

        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        _companionFollower?.SuspendForManualControl();

        // Build simple path: current tile -> target tile (straight line, then adjust)
        var tcs = new TaskCompletionSource<object>();

        EnqueueMainThread(() =>
        {
            var farmer = Game1.player;
            var startTile = farmer.TilePoint;
            var path = FindPath(farmer.currentLocation, startTile, new Point(tx, ty));

            if (path == null || path.Count == 0)
            {
                // Fallback: just teleport-walk directly
                _pathQueue = new Queue<Point>();
                _pathQueue.Enqueue(new Point(tx, ty));
            }
            else
            {
                _pathQueue = path;
            }
            _pathTickCooldown = 0;

            tcs.SetResult(new { ok = true, message = $"Moving to ({tx},{ty}), steps={_pathQueue.Count}" });
        });

        return tcs.Task.GetAwaiter().GetResult();
    }

    /// <summary>
    /// POST /tool  { "name": "Axe" } or { "name": "current" }
    /// Swings the specified tool (or current tool) once.
    /// </summary>
    private object HandleTool(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var name = GetParamOr(p, "name", "current");

        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();

        EnqueueMainThread(() =>
        {
            var farmer = Game1.player;

            if (name != "current")
            {
                var tool = farmer.Items
                    .Where(i => i is Tool)
                    .Cast<Tool>()
                    .FirstOrDefault(t => t.Name.Equals(name, StringComparison.OrdinalIgnoreCase));

                if (tool == null)
                {
                    tcs.SetResult(new { ok = false, error = $"Tool '{name}' not found in inventory" });
                    return;
                }

                farmer.CurrentToolIndex = farmer.Items.IndexOf(tool);
            }

            farmer.BeginUsingTool();
            tcs.SetResult(new { ok = true, tool = farmer.CurrentTool?.Name ?? "none" });
        });

        return tcs.Task.GetAwaiter().GetResult();
    }

    /// <summary>
    /// POST /interact  { }
    /// Triggers an action check at the tile the farmer is facing.
    /// Returns what's on the tile for context.
    /// </summary>
    private object HandleInteract(HttpListenerContext ctx)
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();

        EnqueueMainThread(() =>
        {
            var farmer = Game1.player;
            var loc = farmer.currentLocation;
            var facingTile = GetFacingTile(farmer);
            int ftx = (int)facingTile.X, fty = (int)facingTile.Y;
            var tileVec = new Vector2(ftx, fty);

            bool acted = loc.checkAction(
                new Location(ftx, fty),
                Game1.viewport,
                farmer
            );

            var result = new Dictionary<string, object?>
            {
                ["ok"] = true,
                ["actionTriggered"] = acted,
                ["facingTile"] = new { x = ftx, y = fty }
            };

            if (loc.objects.TryGetValue(tileVec, out var obj))
                result["object"] = obj.Name;
            if (loc.terrainFeatures.TryGetValue(tileVec, out var tf))
            {
                result["terrain"] = tf.GetType().Name;
                if (tf is HoeDirt dirt && dirt.crop != null && dirt.readyForHarvest())
                    result["harvestable"] = true;
            }
            var npc = loc.characters.FirstOrDefault(n => n.TilePoint.X == ftx && n.TilePoint.Y == fty);
            if (npc != null)
                result["npc"] = npc.Name;

            tcs.SetResult(result);
        });

        return tcs.Task.GetAwaiter().GetResult();
    }

    /// <summary>
    /// POST /chat  { "message": "Hello!" }
    /// Sends a chat message visible to all players.
    /// </summary>
    private object HandleChat(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var message = GetParam<string>(p, "message");

        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        EnqueueMainThread(() =>
        {
            Game1.chatBox?.addMessage(message, Color.White);
            if (Context.IsMultiplayer)
            {
                Game1.chatBox?.setText(message);
                Game1.chatBox?.chatBox.RecieveCommandInput('\r');
            }
        });

        return new { ok = true, message };
    }

    private object HandleChatPush(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var sender = p.TryGetValue("sender", out var s) ? s?.ToString() ?? "Nagi" : "Nagi";
        var message = GetParam<string>(p, "message");
        var deliveryKey = GetParamOr(p, "deliveryKey", "").Trim();
        if (!_companionDeliveryLedger.TryBegin(deliveryKey))
        {
            return new
            {
                ok = true,
                duplicate = true,
                deliveryKey = string.IsNullOrWhiteSpace(deliveryKey) ? null : deliveryKey,
                sender,
                message
            };
        }
        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                _chatHud?.AddMessage(sender, message);
                _companionDeliveryLedger.Commit(deliveryKey);
                tcs.SetResult(new
                {
                    ok = true,
                    duplicate = false,
                    deliveryKey = string.IsNullOrWhiteSpace(deliveryKey) ? null : deliveryKey,
                    sender,
                    message
                });
            }
            catch (Exception ex)
            {
                _companionDeliveryLedger.Abort(deliveryKey);
                tcs.SetException(ex);
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleChatHistory()
    {
        // Returns empty if chatHud not initialized - safe fallback
        return new { ok = true, messages = Array.Empty<object>() };
    }

    private object HandleCompanionEvents(HttpListenerContext ctx)
    {
        long after = 0;
        var raw = ctx.Request.QueryString["after"];
        if (!string.IsNullOrWhiteSpace(raw))
            long.TryParse(raw, out after);
        return _companionEvents.ReadAfter(Math.Max(0, after));
    }

    private object HandleCompanionFollow(HttpListenerContext ctx)
    {
        if (_companionFollower == null)
            return new { ok = false, error = "Companion follower is not initialized" };

        if (ctx.Request.HttpMethod.Equals("POST", StringComparison.OrdinalIgnoreCase))
        {
            var p = ReadJson(ctx);
            var enabled = GetParamOr(p, "enabled", _companionFollower.Enabled);
            var tcs = new TaskCompletionSource<object>();
            EnqueueMainThread(() =>
            {
                _companionFollower.Enabled = enabled;
                if (_modConfig != null)
                {
                    _modConfig.CompanionEnabled = enabled;
                    Helper.WriteConfig(_modConfig);
                }
                if (!enabled)
                    ClearMovementState();
                tcs.SetResult(new { ok = true, follow = _companionFollower.Snapshot() });
            });
            return tcs.Task.GetAwaiter().GetResult();
        }

        return new { ok = true, follow = _companionFollower.Snapshot() };
    }

    private object HandleCompanionWork(HttpListenerContext ctx)
    {
        if (_companionWorkmate == null)
            return new { ok = false, error = "Companion workmate is not initialized" };
        if (!ctx.Request.HttpMethod.Equals("POST", StringComparison.OrdinalIgnoreCase))
            return new { ok = true, work = _companionWorkmate.Snapshot() };

        var p = ReadJson(ctx);
        var task = GetParamOr(p, "task", "status").Trim().ToLowerInvariant();
        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            if (task == "status")
            {
                tcs.SetResult(new { ok = true, work = _companionWorkmate.Snapshot() });
                return;
            }
            bool accepted = _companionWorkmate.Request(task);
            tcs.SetResult(new
            {
                ok = accepted,
                task,
                error = accepted ? null : "Unknown companion work task",
                work = _companionWorkmate.Snapshot()
            });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleCompanionMailStatus(HttpListenerContext ctx)
    {
        if (!ctx.Request.HttpMethod.Equals("GET", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Mail status requires GET");
        if (!Context.IsWorldReady || Game1.player == null)
        {
            return new
            {
                ok = true,
                worldReady = false,
                pendingMailIds = Array.Empty<string>(),
                registeredMailIds = _companionMailRegistry.RegisteredIds()
            };
        }

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            if (!Context.IsWorldReady || Game1.player == null)
            {
                tcs.SetResult(new
                {
                    ok = true,
                    worldReady = false,
                    pendingMailIds = Array.Empty<string>(),
                    registeredMailIds = _companionMailRegistry.RegisteredIds()
                });
                return;
            }

            var pendingMailIds = Game1.player.mailForTomorrow
                .Concat(Game1.player.mailbox)
                .Where(id => !string.IsNullOrWhiteSpace(id))
                .Distinct(StringComparer.Ordinal)
                .OrderBy(id => id, StringComparer.Ordinal)
                .ToArray();
            tcs.SetResult(new
            {
                ok = true,
                worldReady = true,
                pendingMailIds,
                registeredMailIds = _companionMailRegistry.RegisteredIds()
            });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleCompanionMailRegister(HttpListenerContext ctx)
    {
        if (!ctx.Request.HttpMethod.Equals("POST", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Mail registration requires POST");
        if (!Context.IsWorldReady || Game1.player == null)
            throw new InvalidOperationException("World not ready");

        var p = ReadJson(ctx);
        var kind = GetParamOr(p, "kind", "").Trim();
        var queue = GetParamOr(p, "queue", false);
        if (!kind.Equals("stardew_marriage_mail_registration", StringComparison.Ordinal))
            throw new InvalidOperationException("Unsupported mail registration kind");
        if (queue)
            throw new InvalidOperationException("Mail registration requires queue=false");

        var mailId = GetParam<string>(p, "mailId");
        var sender = GetParamOr(p, "sender", "");
        var title = GetParamOr(p, "title", "");
        var text = GetParam<string>(p, "text");
        var deliveryKey = GetParam<string>(p, "deliveryKey");
        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                var registration = _companionMailRegistry.Register(mailId, sender, title, text, deliveryKey);
                Helper.GameContent.InvalidateCache("Data/Mail");
                tcs.SetResult(new
                {
                    ok = true,
                    duplicate = registration.Duplicate,
                    mailId = registration.Entry.MailId,
                    deliveryKey = registration.Entry.DeliveryKey,
                    queue = false
                });
            }
            catch (Exception ex)
            {
                tcs.SetException(ex);
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleCompanionMail(HttpListenerContext ctx)
    {
        if (!ctx.Request.HttpMethod.Equals("POST", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Mail delivery requires POST");
        if (!Context.IsWorldReady || Game1.player == null)
            throw new InvalidOperationException("World not ready");

        var p = ReadJson(ctx);
        var kind = GetParamOr(p, "kind", "").Trim();
        if (!kind.Equals("stardew_marriage_mail", StringComparison.Ordinal))
            throw new InvalidOperationException("Unsupported mail delivery kind");

        var mailId = GetParam<string>(p, "mailId");
        var sender = GetParamOr(p, "sender", "");
        var title = GetParamOr(p, "title", "");
        var text = GetParam<string>(p, "text");
        var deliveryKey = GetParam<string>(p, "deliveryKey");
        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                if (!Context.IsWorldReady || Game1.player == null)
                    throw new InvalidOperationException("World not ready");

                var registration = _companionMailRegistry.Register(mailId, sender, title, text, deliveryKey);
                Helper.GameContent.InvalidateCache("Data/Mail");
                bool duplicate = Game1.player.hasOrWillReceiveMail(registration.Entry.MailId);
                if (!duplicate)
                    Game1.addMailForTomorrow(registration.Entry.MailId, false, false);
                tcs.SetResult(new
                {
                    ok = true,
                    duplicate,
                    queuedForTomorrow = !duplicate,
                    mailId = registration.Entry.MailId,
                    deliveryKey = registration.Entry.DeliveryKey
                });
            }
            catch (Exception ex)
            {
                tcs.SetException(ex);
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleCompanionChests(HttpListenerContext ctx)
    {
        if (!ctx.Request.HttpMethod.Equals("GET", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Chest listing requires GET");
        if (!Context.IsWorldReady || Game1.player == null)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var chests = _householdCatalog.List();
            tcs.SetResult(new { ok = true, count = chests.Length, chests });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleCompanionItemQuery(HttpListenerContext ctx)
    {
        if (!ctx.Request.HttpMethod.Equals("GET", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Item query requires GET");
        if (!Context.IsWorldReady || Game1.player == null)
            throw new InvalidOperationException("World not ready");
        var query = (ctx.Request.QueryString["q"] ?? "").Trim();
        if (string.IsNullOrWhiteSpace(query))
            throw new InvalidOperationException("Item query requires q");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var matches = _householdCatalog.List(query);
            int total = matches.Sum(match => match.items.Sum(item => item.count));
            tcs.SetResult(new { ok = true, query, total, chestCount = matches.Length, matches });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleCompanionChestLabel(HttpListenerContext ctx)
    {
        if (!ctx.Request.HttpMethod.Equals("POST", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Chest label requires POST");
        if (!Context.IsWorldReady || Game1.player == null)
            throw new InvalidOperationException("World not ready");
        var p = ReadJson(ctx);
        var locationName = GetParam<string>(p, "location");
        var x = GetParam<int>(p, "x");
        var y = GetParam<int>(p, "y");
        var label = GetParamOr(p, "label", "").Trim();
        if (label.Length > 40)
            throw new InvalidOperationException("Chest label must be 40 characters or fewer");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var location = Game1.getLocationFromName(locationName);
            if (location == null)
            {
                tcs.SetResult(new { ok = false, error = $"Location '{locationName}' not found" });
                return;
            }
            var tile = new Vector2(x, y);
            if (!location.objects.TryGetValue(tile, out var obj) || obj is not Chest chest)
            {
                tcs.SetResult(new { ok = false, error = $"Chest not found at {locationName} ({x},{y})" });
                return;
            }
            if (string.IsNullOrWhiteSpace(label))
                chest.modData.Remove(HouseholdCatalog.ChestLabelKey);
            else
                chest.modData[HouseholdCatalog.ChestLabelKey] = label;
            tcs.SetResult(new
            {
                ok = true,
                location = location.NameOrUniqueName,
                x,
                y,
                label = _householdCatalog.GetLabel(chest)
            });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleCompanionChestBoard(HttpListenerContext ctx)
    {
        if (!ctx.Request.HttpMethod.Equals("POST", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Chest board registration requires POST");
        if (!Context.IsWorldReady || Game1.player == null)
            throw new InvalidOperationException("World not ready");
        var p = ReadJson(ctx);
        var locationName = GetParam<string>(p, "location");
        var x = GetParam<int>(p, "x");
        var y = GetParam<int>(p, "y");
        var title = GetParamOr(p, "title", "家庭箱子布告栏").Trim();
        if (string.IsNullOrWhiteSpace(title))
            title = "家庭箱子布告栏";
        if (title.Length > 40)
            throw new InvalidOperationException("Chest board title must be 40 characters or fewer");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var location = Game1.getLocationFromName(locationName);
            if (location == null)
            {
                tcs.SetResult(new { ok = false, error = $"Location '{locationName}' not found" });
                return;
            }
            var tile = new Vector2(x, y);
            if (!location.objects.TryGetValue(tile, out var obj)
                || !obj.Name.Contains("Sign", StringComparison.OrdinalIgnoreCase))
            {
                tcs.SetResult(new { ok = false, error = $"Sign not found at {locationName} ({x},{y})" });
                return;
            }
            obj.modData[HouseholdBoardKey] = title;
            tcs.SetResult(new { ok = true, location = location.NameOrUniqueName, x, y, title });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleCompanionHouseholdOrganize(HttpListenerContext ctx)
    {
        if (!ctx.Request.HttpMethod.Equals("POST", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Household organization requires POST");
        if (!Context.IsWorldReady || Game1.player == null)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var summary = _householdInventory!.Organize(Game1.player);
            tcs.SetResult(new
            {
                ok = true,
                player = new { id = Game1.player.UniqueMultiplayerID, name = Game1.player.Name },
                summary.moved,
                summary.skipped,
                summary.movedStacks,
                summary.movedItems,
                summary.remainingStacks
            });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleCompanionHouseholdWithdraw(HttpListenerContext ctx)
    {
        if (!ctx.Request.HttpMethod.Equals("POST", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Household withdrawal requires POST");
        if (!Context.IsWorldReady || Game1.player == null)
            throw new InvalidOperationException("World not ready");
        var p = ReadJson(ctx);
        var query = GetParam<string>(p, "query").Trim();
        var requested = GetParamOr(p, "count", 1);
        if (string.IsNullOrWhiteSpace(query))
            throw new InvalidOperationException("Household withdrawal requires query");
        if (requested <= 0 || requested > 99_999)
            throw new InvalidOperationException("Household withdrawal count must be between 1 and 99999");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var farmer = Game1.player;
            var summary = _householdInventory!.Withdraw(farmer, query, requested);

            tcs.SetResult(new
            {
                ok = summary.moved > 0,
                summary.query,
                summary.requested,
                summary.available,
                summary.moved,
                summary.remaining,
                summary.inventoryFull,
                summary.sources,
                player = new
                {
                    id = farmer.UniqueMultiplayerID,
                    name = farmer.Name,
                    freeSlots = farmer.freeSpotsInInventory()
                }
            });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private void AutoOrganizeCompanionInventory(UpdateTickedEventArgs e)
    {
        if (!e.IsMultipleOf(20)
            || Context.IsMainPlayer
            || _modConfig?.CyberbossCompanionMode != true
            || Game1.player == null
            || Game1.activeClickableMenu != null
            || Game1.CurrentEvent != null)
        {
            return;
        }

        bool requested = _companionHouseholdOrganizePending
            || Game1.player.freeSpotsInInventory() <= 1;
        if (!requested)
            return;

        _companionHouseholdOrganizePending = false;
        _householdInventory!.Organize(Game1.player);
    }

    private bool TryOpenHouseholdBoard()
    {
        if (Game1.player == null || Game1.player.currentLocation == null)
            return false;
        var facingTile = GetFacingTile(Game1.player);
        if (!Game1.player.currentLocation.objects.TryGetValue(facingTile, out var obj)
            || !obj.modData.TryGetValue(HouseholdBoardKey, out var title))
            return false;

        var entries = _householdCatalog.List()
            .Where(entry => !string.IsNullOrWhiteSpace(entry.label))
            .OrderBy(entry => entry.label, StringComparer.Ordinal)
            .ThenBy(entry => entry.location, StringComparer.Ordinal)
            .ThenBy(entry => entry.y)
            .ThenBy(entry => entry.x)
            .ToArray();
        var lines = new List<string> { string.IsNullOrWhiteSpace(title) ? "家庭箱子布告栏" : title! };
        if (entries.Length == 0)
        {
            lines.Add("还没有命名的家庭箱子。整理好以后，让爸爸替箱子写名字吧。");
        }
        else
        {
            lines.AddRange(entries.Select(entry =>
                $"{entry.label} — {entry.location} ({entry.x},{entry.y})  {entry.usedSlots}/{entry.capacity}"));
        }
        Game1.activeClickableMenu = new DialogueBox(string.Join("\n", lines));
        _companionEvents.Add("household_board_opened", new
        {
            title = lines[0],
            entries = entries.Length
        }, Game1.player);
        return true;
    }

    private object HandleCompanionState()
    {
        if (!Context.IsWorldReady)
            return new { ok = true, worldReady = false, port = _port, processId = Environment.ProcessId };

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            if (!Context.IsWorldReady || Game1.player == null)
            {
                tcs.SetResult(new { ok = true, worldReady = false, port = _port, processId = Environment.ProcessId });
                return;
            }

            var local = Game1.player;
            var master = Game1.MasterPlayer;
            var location = local.currentLocation;
            bool isMainPlayer = master != null && local.UniqueMultiplayerID == master.UniqueMultiplayerID;
            var nearbyNpcs = location.characters
                .Where(npc => Math.Abs(npc.TilePoint.X - local.TilePoint.X) <= 12
                    && Math.Abs(npc.TilePoint.Y - local.TilePoint.Y) <= 12)
                .Select(npc => new
                {
                    name = npc.Name,
                    x = npc.TilePoint.X,
                    y = npc.TilePoint.Y
                })
                .ToArray();
            var nearbyObjects = location.objects.Pairs
                .Where(pair => Math.Abs((int)pair.Key.X - local.TilePoint.X) <= 8
                    && Math.Abs((int)pair.Key.Y - local.TilePoint.Y) <= 8)
                .Select(pair => new
                {
                    name = pair.Value.Name,
                    x = (int)pair.Key.X,
                    y = (int)pair.Key.Y
                })
                .Take(30)
                .ToArray();
            var nearbyCrops = location.terrainFeatures.Pairs
                .Where(pair => pair.Value is HoeDirt dirt && dirt.crop != null
                    && Math.Abs((int)pair.Key.X - local.TilePoint.X) <= 8
                    && Math.Abs((int)pair.Key.Y - local.TilePoint.Y) <= 8)
                .Select(pair =>
                {
                    var dirt = (HoeDirt)pair.Value;
                    return new
                    {
                        crop = dirt.crop!.indexOfHarvest.Value,
                        x = (int)pair.Key.X,
                        y = (int)pair.Key.Y,
                        phase = dirt.crop.currentPhase.Value,
                        harvestable = dirt.readyForHarvest()
                    };
                })
                .Take(30)
                .ToArray();
            var nearbyMonsters = location.characters
                .OfType<Monster>()
                .Where(monster => Math.Abs(monster.TilePoint.X - local.TilePoint.X) <= 12
                    && Math.Abs(monster.TilePoint.Y - local.TilePoint.Y) <= 12)
                .Select(monster => new
                {
                    name = monster.Name,
                    x = monster.TilePoint.X,
                    y = monster.TilePoint.Y,
                    health = monster.Health
                })
                .ToArray();
            var onlineFarmers = Game1.getOnlineFarmers()
                .Select(farmer => new
                {
                    id = farmer.UniqueMultiplayerID,
                    name = farmer.Name,
                    isMainPlayer = master != null && farmer.UniqueMultiplayerID == master.UniqueMultiplayerID,
                    location = farmer.currentLocation?.NameOrUniqueName,
                    x = farmer.TilePoint.X,
                    y = farmer.TilePoint.Y,
                    facingDirection = farmer.FacingDirection,
                    currentItem = farmer.CurrentItem?.Name,
                    currentTool = farmer.CurrentTool?.Name
                })
                .ToArray();
            var spousePlayerId = local.team.GetSpouse(local.UniqueMultiplayerID);
            var spousePlayer = spousePlayerId.HasValue
                ? Game1.GetPlayer(spousePlayerId.Value, false)
                : null;
            bool spousePlayerOnline = spousePlayerId.HasValue
                && onlineFarmers.Any(farmer => farmer.id == spousePlayerId.Value);

            tcs.SetResult(new
            {
                ok = true,
                worldReady = true,
                port = _port,
                processId = Environment.ProcessId,
                companionMode = new
                {
                    followEnabled = _companionFollower?.Enabled == true,
                    cyberbossChatRelay = _modConfig?.CyberbossCompanionMode == true,
                    speedMultiplier = Math.Clamp(_modConfig?.CompanionSpeedMultiplier ?? 1.6f, 1f, 2.5f),
                    catchUpSpeedMultiplier = Math.Clamp(_modConfig?.CompanionCatchUpSpeedMultiplier ?? 2f, 1f, 3f),
                    followStartDistance = Math.Clamp(_modConfig?.CompanionFollowStartDistance ?? 6f, 2f, 20f),
                    followStopDistance = Math.Clamp(_modConfig?.CompanionFollowStopDistance ?? 5f, 1f, 20f),
                    workmateEnabled = _companionWorkmate?.Enabled == true,
                    autoSkipEvents = _modConfig?.CompanionAutoSkipEvents == true,
                    eventRunnerEnabled = _modConfig?.CompanionEventRunnerEnabled == true,
                    autoCloseShippingMenu = _modConfig?.CompanionAutoCloseShippingMenu == true,
                    autoSleep = _modConfig?.CompanionAutoSleep == true,
                    autoSleepEarliestTime = Math.Clamp(_modConfig?.CompanionAutoSleepEarliestTime ?? 2200, 600, 2600),
                    autoConfirmMorning = _modConfig?.CompanionAutoConfirmMorning == true,
                    festivalJoinPending = _companionFestivalJoinPending
                },
                player = new
                {
                    id = local.UniqueMultiplayerID,
                    name = local.Name,
                    isMainPlayer,
                    role = isMainPlayer ? "target" : "companion",
                    location = location.NameOrUniqueName,
                    homeLocation = local.homeLocation.Value,
                    spouseHomeLocation = spousePlayer?.homeLocation.Value,
                    x = local.TilePoint.X,
                    y = local.TilePoint.Y,
                    facingDirection = local.FacingDirection,
                    currentItem = local.CurrentItem?.Name,
                    currentTool = local.CurrentTool?.Name,
                    isInBed = local.isInBed.Value,
                    hostIsInBed = master?.isInBed.Value,
                    sleepReadyCount = GetSleepReadyCount(),
                    observedHostAwakeThisDay = _companionObservedHostAwakeThisDay,
                    isMoving = _pathQueue != null && _pathQueue.Count > 0
                },
                time = new
                {
                    timeOfDay = Game1.timeOfDay,
                    dayOfMonth = Game1.dayOfMonth,
                    season = Game1.currentSeason,
                    year = Game1.year,
                    totalDays = Game1.Date.TotalDays,
                    weather = ResolveWeather()
                },
                playerRelationship = new
                {
                    engagedWithPlayer = local.team.IsEngaged(local.UniqueMultiplayerID),
                    marriedToPlayer = local.team.IsMarried(local.UniqueMultiplayerID),
                    spousePlayerId,
                    spousePlayerName = spousePlayer?.Name,
                    spousePlayerOnline
                },
                localUi = new
                {
                    activeMenu = Game1.activeClickableMenu?.GetType().Name,
                    activeEvent = location.currentEvent?.id,
                    eventUp = Game1.eventUp
                },
                nearbyNpcs,
                nearbyObjects,
                nearbyCrops,
                nearbyMonsters,
                onlineFarmers,
                follow = _companionFollower?.Snapshot(),
                work = _companionWorkmate?.Snapshot()
            });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private static string ResolveWeather()
    {
        if (Game1.isLightning) return "storm";
        if (Game1.isSnowing) return "snow";
        if (Game1.isRaining) return "rain";
        return "sunny";
    }

    /// <summary>
    /// POST /emote  { "id": 16 }
    /// Plays an emote animation on the farmer.
    /// Local icon indices in Stardew 1.6.15 include 20=heart, 24=sleep, 28=sad, 32=happy, 16=exclamation, 56=note.
    /// </summary>
    private object HandleEmote(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var id = GetParam<int>(p, "id");
        var targetRole = GetParamOr(p, "targetRole", "local");
        var emoteName = GetParamOr(p, "name", "");
        var networked = GetParamOr(p, "networked", false);

        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            Farmer? target = Game1.player;
            if (targetRole.Equals("companion", StringComparison.OrdinalIgnoreCase))
            {
                var masterId = Game1.MasterPlayer?.UniqueMultiplayerID;
                target = Game1.getOnlineFarmers()
                    .FirstOrDefault(farmer => !masterId.HasValue || farmer.UniqueMultiplayerID != masterId.Value);
            }
            if (target == null)
            {
                tcs.SetResult(new { ok = false, error = $"No online player for targetRole '{targetRole}'" });
                return;
            }
            if (target.UniqueMultiplayerID == Game1.player.UniqueMultiplayerID
                && !Context.IsMainPlayer)
            {
                ShowCompanionEmote(id);
            }
            else if (networked && !string.IsNullOrWhiteSpace(emoteName))
                target.netDoEmote(emoteName);
            else
                target.doEmote(id);
            tcs.SetResult(new
            {
                ok = true,
                emoteId = id,
                emoteName = string.IsNullOrWhiteSpace(emoteName) ? null : emoteName,
                networked,
                targetRole,
                player = new { id = target.UniqueMultiplayerID, name = target.Name }
            });
        });

        return tcs.Task.GetAwaiter().GetResult();
    }

    /// <summary>
    /// GET /state
    /// Returns comprehensive game state.
    /// </summary>
    private object HandleState()
    {
        if (!Context.IsWorldReady)
            return new { ok = true, worldReady = false };

        var farmer = Game1.player;
        var loc = farmer.currentLocation;

        var npcs = loc.characters
            .Select(n => new
            {
                name = n.Name,
                x = n.TilePoint.X,
                y = n.TilePoint.Y
            }).ToList();

        var inventory = farmer.Items
            .Where(i => i != null)
            .Select(i =>
            {
                var entry = new Dictionary<string, object?>
                {
                    ["name"] = i.Name,
                    ["stack"] = i.Stack,
                    ["category"] = i.getCategoryName()
                };
                if (i is WateringCan wc)
                {
                    entry["waterLeft"] = wc.WaterLeft;
                    entry["waterMax"] = wc.waterCanMax;
                }
                return entry;
            }).ToList();

        var menuInfo = (object?)null;
        if (Game1.activeClickableMenu != null)
        {
            var menuType = Game1.activeClickableMenu.GetType().Name;
            var dialogueText = "";
            if (Game1.activeClickableMenu is StardewValley.Menus.DialogueBox db)
            {
                try { dialogueText = db.getCurrentString() ?? ""; } catch { }
            }
            menuInfo = new
            {
                type = menuType,
                dialogue = string.IsNullOrEmpty(dialogueText) ? null : dialogueText
            };
        }

        var eventInfo = (object?)null;
        if (loc.currentEvent != null)
        {
            var ev = loc.currentEvent;
            string? evDialogue = null;
            if (Game1.activeClickableMenu is DialogueBox evDb)
            {
                try { evDialogue = evDb.getCurrentString(); } catch { }
            }
            eventInfo = new
            {
                id = ev.id,
                skippable = ev.skippable,
                message = evDialogue
            };
        }

        return new
        {
            ok = true,
            worldReady = true,
            player = new
            {
                name = farmer.Name,
                x = farmer.TilePoint.X,
                y = farmer.TilePoint.Y,
                health = farmer.health,
                maxHealth = farmer.maxHealth,
                stamina = farmer.Stamina,
                maxStamina = farmer.MaxStamina,
                money = farmer.Money,
                currentTool = farmer.CurrentTool?.Name,
                facingDirection = farmer.FacingDirection,
                isMoving = _pathQueue != null && _pathQueue.Count > 0,
                fishing = farmer.CurrentTool is FishingRod rod ? new
                {
                    isCasting = rod.isTimingCast,
                    isFishing = rod.isFishing,
                    isNibbling = rod.isNibbling,
                    isReeling = rod.isReeling,
                    hit = rod.hit
                } : null
            },
            location = new
            {
                name = loc.Name,
                mapWidth = loc.Map.DisplayWidth / 64,
                mapHeight = loc.Map.DisplayHeight / 64
            },
            time = new
            {
                timeOfDay = Game1.timeOfDay,
                dayOfMonth = Game1.dayOfMonth,
                season = Game1.currentSeason,
                year = Game1.year
            },
            activeMenu = menuInfo,
            activeEvent = eventInfo,
            npcs,
            inventory
        };
    }

    /// <summary>
    /// GET /surroundings  ?radius=10
    /// Returns tile info around the player: passability, objects, terrain features, buildings, NPCs.
    /// </summary>
    private object HandleSurroundings(HttpListenerContext ctx)
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var qs = ctx.Request.QueryString;
        int radius = 10;
        if (int.TryParse(qs["radius"], out var r) && r > 0 && r <= 30)
            radius = r;

        var farmer = Game1.player;
        var loc = farmer.currentLocation;
        var cx = farmer.TilePoint.X;
        var cy = farmer.TilePoint.Y;

        var tiles = new List<object>();

        for (int dy = -radius; dy <= radius; dy++)
        {
            for (int dx = -radius; dx <= radius; dx++)
            {
                int tx = cx + dx, ty = cy + dy;
                if (tx < 0 || ty < 0) continue;
                var mapW = loc.Map.DisplayWidth / 64;
                var mapH = loc.Map.DisplayHeight / 64;
                if (tx >= mapW || ty >= mapH) continue;

                var tileVec = new Vector2(tx, ty);
                var passable = loc.isTilePassable(tileVec);

                string? objName = null;
                if (loc.objects.TryGetValue(tileVec, out var obj))
                    objName = obj.Name;

                string? terrainName = null;
                bool diggable = loc.doesTileHaveProperty(tx, ty, "Diggable", "Back") != null;
                bool watered = false;
                string? cropName = null;
                int cropPhase = -1;
                bool harvestable = false;

                if (loc.terrainFeatures.TryGetValue(tileVec, out var tf))
                {
                    terrainName = tf.GetType().Name;
                    if (tf is HoeDirt dirt)
                    {
                        terrainName = "HoeDirt";
                        watered = dirt.state.Value == 1;
                        if (dirt.crop != null)
                        {
                            cropName = dirt.crop.indexOfHarvest.Value;
                            cropPhase = dirt.crop.currentPhase.Value;
                            harvestable = dirt.readyForHarvest();
                        }
                    }
                    else if (tf is Tree tree)
                    {
                        terrainName = $"Tree:{tree.treeType.Value}";
                    }
                    else if (tf is GiantCrop gc)
                    {
                        terrainName = "GiantCrop";
                    }
                }

                string? resourceName = null;
                var clump = loc.resourceClumps.FirstOrDefault(c =>
                    c.Tile == tileVec || (tx >= c.Tile.X && tx < c.Tile.X + c.width.Value
                    && ty >= c.Tile.Y && ty < c.Tile.Y + c.height.Value));
                if (clump != null)
                    resourceName = clump.parentSheetIndex.Value switch
                    {
                        600 => "LargeStump",
                        602 => "LargeLog",
                        622 => "MeteoriteOre",
                        672 => "LargeBoulder",
                        752 => "LargeBoulder",
                        754 => "LargeBoulder",
                        _ => $"Clump:{clump.parentSheetIndex.Value}"
                    };

                bool hasInfo = !passable || objName != null || terrainName != null
                    || resourceName != null || diggable || cropName != null;
                if (hasInfo)
                {
                    var tile = new Dictionary<string, object?> { ["x"] = tx, ["y"] = ty, ["passable"] = passable };
                    if (diggable) tile["diggable"] = true;
                    if (objName != null) tile["object"] = objName;
                    if (terrainName != null) tile["terrain"] = terrainName;
                    if (resourceName != null) tile["resource"] = resourceName;
                    if (cropName != null)
                    {
                        tile["crop"] = cropName;
                        tile["cropPhase"] = cropPhase;
                        tile["harvestable"] = harvestable;
                    }
                    if (watered) tile["watered"] = true;
                    tiles.Add(tile);
                }
            }
        }

        var nearbyNpcs = loc.characters
            .Where(n => !(n is Monster) && Math.Abs(n.TilePoint.X - cx) <= radius && Math.Abs(n.TilePoint.Y - cy) <= radius)
            .Select(n => new { name = n.Name, x = n.TilePoint.X, y = n.TilePoint.Y })
            .ToList();

        var nearbyMonsters = loc.characters
            .OfType<Monster>()
            .Where(m => Math.Abs(m.TilePoint.X - cx) <= radius && Math.Abs(m.TilePoint.Y - cy) <= radius)
            .Select(m => new { name = m.Name, x = m.TilePoint.X, y = m.TilePoint.Y, health = m.Health, maxHealth = m.MaxHealth })
            .ToList();

        var nearbyFarmers = Game1.getOnlineFarmers()
            .Where(f => f != farmer && f.currentLocation == loc
                && Math.Abs(f.TilePoint.X - cx) <= radius && Math.Abs(f.TilePoint.Y - cy) <= radius)
            .Select(f => new { name = f.Name, x = f.TilePoint.X, y = f.TilePoint.Y })
            .ToList();

        return new
        {
            ok = true,
            center = new { x = cx, y = cy },
            radius,
            location = loc.Name,
            tiles,
            npcs = nearbyNpcs,
            monsters = nearbyMonsters,
            farmers = nearbyFarmers
        };
    }

    /// <summary>
    /// GET /alerts ?peek=true
    /// Returns queued game/system alerts. By default this drains the queue.
    /// </summary>
    private object HandleAlerts(HttpListenerContext ctx)
    {
        var qs = ctx.Request.QueryString;
        bool peek = bool.TryParse(qs["peek"], out var p) && p;

        lock (_alertLock)
        {
            var alerts = _alertQueue.ToList();
            if (!peek)
                _alertQueue.Clear();

            return new
            {
                ok = true,
                count = alerts.Count,
                alerts
            };
        }
    }

    /// <summary>
    /// POST /face  { "direction": 2 }
    /// Sets the farmer's facing direction. 0=up, 1=right, 2=down, 3=left
    /// </summary>
    private object HandleFace(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var dir = GetParam<int>(p, "direction");
        if (dir < 0 || dir > 3)
            throw new InvalidOperationException("direction must be 0-3 (up/right/down/left)");

        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            Game1.player.FacingDirection = dir;
            tcs.SetResult(new { ok = true, direction = dir });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    /// <summary>
    /// POST /select  { "name": "Parsnip Seeds" }
    /// Selects an inventory item by name (sets it as the active toolbar slot).
    /// </summary>
    private object HandleSelect(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var name = GetParam<string>(p, "name");

        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var farmer = Game1.player;
            var idx = -1;
            for (int i = 0; i < farmer.Items.Count; i++)
            {
                if (farmer.Items[i] != null &&
                    farmer.Items[i].Name.Equals(name, StringComparison.OrdinalIgnoreCase))
                {
                    idx = i;
                    break;
                }
            }

            if (idx < 0)
            {
                tcs.SetResult(new { ok = false, error = $"Item '{name}' not found in inventory" });
                return;
            }

            farmer.CurrentToolIndex = idx;
            tcs.SetResult(new { ok = true, selected = name, slot = idx });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    /// <summary>
    /// POST /use  { "force": false }
    /// Uses the currently held item with pre-validation.
    /// Tools: checks if facing tile is appropriate (hoe→diggable empty, wateringcan→HoeDirt, axe→tree/stump, pickaxe→stone).
    /// Placeables: checks tile is clear. Pass force=true to skip validation.
    /// </summary>
    private object HandleUse(HttpListenerContext ctx)
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var p = ReadJson(ctx);
        var force = GetParamOr(p, "force", false);

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var farmer = Game1.player;
            var item = farmer.CurrentItem;
            if (item == null)
            {
                tcs.SetResult(new { ok = false, error = "No item selected" });
                return;
            }

            var facingTile = GetFacingTile(farmer);
            var loc = farmer.currentLocation;
            int ftx = (int)facingTile.X, fty = (int)facingTile.Y;
            var tileVec = new Vector2(ftx, fty);

            if (item is Tool tool && !force)
            {
                var validation = ValidateToolUse(tool, loc, tileVec, ftx, fty);
                if (validation != null)
                {
                    tcs.SetResult(new { ok = false, error = validation,
                        tile = new { x = ftx, y = fty }, tool = tool.Name });
                    return;
                }
            }

            if (item is Tool)
            {
                farmer.BeginUsingTool();
                tcs.SetResult(new { ok = true, action = "tool", item = item.Name,
                    tile = new { x = ftx, y = fty } });
            }
            else if (item is StardewValley.Object obj)
            {
                int px = ftx * 64, py = fty * 64;
                bool placed = obj.placementAction(loc, px, py, farmer);
                if (placed)
                {
                    farmer.reduceActiveItemByOne();
                    tcs.SetResult(new { ok = true, action = "placed", item = item.Name,
                        tile = new { x = ftx, y = fty } });
                }
                else
                {
                    tcs.SetResult(new { ok = false, error = $"Cannot place '{item.Name}' here",
                        tile = new { x = ftx, y = fty } });
                }
            }
            else
            {
                tcs.SetResult(new { ok = false, error = $"Cannot use '{item.Name}' (unsupported item type)" });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private string? ValidateToolUse(Tool tool, GameLocation loc, Vector2 tileVec, int tx, int ty)
    {
        bool hasObj = loc.objects.ContainsKey(tileVec);
        loc.terrainFeatures.TryGetValue(tileVec, out var tf);
        bool diggable = loc.doesTileHaveProperty(tx, ty, "Diggable", "Back") != null;

        switch (tool)
        {
            case Hoe:
                if (tf is HoeDirt)
                    return "Tile already tilled";
                if (hasObj)
                    return $"Tile blocked by object: {loc.objects[tileVec].Name}";
                if (!diggable)
                    return "Tile is not diggable";
                return null;

            case WateringCan:
                if (tf is not HoeDirt dirt)
                    return "No tilled soil here — till first";
                if (dirt.state.Value == 1)
                    return "Already watered";
                return null;

            case Axe:
                bool hasTree = tf is Tree;
                bool hasStump = loc.resourceClumps.Any(c =>
                    (c.parentSheetIndex.Value == 600 || c.parentSheetIndex.Value == 602)
                    && tx >= c.Tile.X && tx < c.Tile.X + c.width.Value
                    && ty >= c.Tile.Y && ty < c.Tile.Y + c.height.Value);
                bool hasTwig = hasObj && loc.objects[tileVec].Name == "Twig";
                if (!hasTree && !hasStump && !hasTwig)
                    return "Nothing to chop here";
                return null;

            case Pickaxe:
                bool hasStone = hasObj && loc.objects[tileVec].Name == "Stone";
                bool hasBoulder = loc.resourceClumps.Any(c =>
                    (c.parentSheetIndex.Value == 672 || c.parentSheetIndex.Value == 752 || c.parentSheetIndex.Value == 754 || c.parentSheetIndex.Value == 622)
                    && tx >= c.Tile.X && tx < c.Tile.X + c.width.Value
                    && ty >= c.Tile.Y && ty < c.Tile.Y + c.height.Value);
                if (!hasStone && !hasBoulder && tf is not HoeDirt)
                    return "Nothing to break here";
                return null;

            default:
                return null;
        }
    }

    /// <summary>
    /// GET /map
    /// Returns buildings, warps, NPCs, and other farmers for the current location.
    /// Provides everything needed for long-range pathfinding and navigation.
    /// </summary>
    private object HandleMap()
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var farmer = Game1.player;
            var loc = farmer.currentLocation;
            var mapWidth = loc.Map.DisplayWidth / 64;
            var mapHeight = loc.Map.DisplayHeight / 64;

            // Buildings (Farm, etc.)
            var buildings = new List<object>();
            if (loc is Farm farm)
            {
                foreach (var b in farm.buildings)
                {
                    var entry = new Dictionary<string, object?>
                    {
                        ["type"] = b.buildingType.Value,
                        ["x"] = b.tileX.Value,
                        ["y"] = b.tileY.Value,
                        ["width"] = b.tilesWide.Value,
                        ["height"] = b.tilesHigh.Value
                    };
                    if (b.humanDoor.Value != Point.Zero || b.humanDoor.Value != default)
                    {
                        entry["doorX"] = b.tileX.Value + b.humanDoor.X;
                        entry["doorY"] = b.tileY.Value + b.humanDoor.Y;
                    }
                    buildings.Add(entry);
                }
            }

            // Warps (exits/entrances to other maps)
            var warps = loc.warps
                .Select(w => new
                {
                    x = w.X,
                    y = w.Y,
                    targetLocation = w.TargetName,
                    targetX = w.TargetX,
                    targetY = w.TargetY
                }).ToList();

            // All NPCs in current location
            var npcs = loc.characters
                .Select(n => new
                {
                    name = n.Name,
                    x = n.TilePoint.X,
                    y = n.TilePoint.Y
                }).ToList();

            // All other farmers in current location
            var farmers = Game1.getOnlineFarmers()
                .Where(f => f != farmer && f.currentLocation == loc)
                .Select(f => new
                {
                    name = f.Name,
                    x = f.TilePoint.X,
                    y = f.TilePoint.Y
                }).ToList();

            // Animals (if on farm or animal building interior)
            var animals = new List<object>();
            if (loc is Farm farmLoc)
            {
                foreach (var a in farmLoc.animals.Values)
                    animals.Add(new { name = a.Name, type = a.type.Value, x = a.TilePoint.X, y = a.TilePoint.Y });
            }
            else if (loc is AnimalHouse ah)
            {
                foreach (var a in ah.animals.Values)
                    animals.Add(new { name = a.Name, type = a.type.Value, x = a.TilePoint.X, y = a.TilePoint.Y });
            }

            tcs.SetResult(new
            {
                ok = true,
                player = new { x = farmer.TilePoint.X, y = farmer.TilePoint.Y },
                location = new
                {
                    name = loc.Name,
                    width = mapWidth,
                    height = mapHeight
                },
                buildings,
                warps,
                npcs,
                farmers,
                animals
            });
        });

        return tcs.Task.GetAwaiter().GetResult();
    }

    /// <summary>
    /// POST /buy  { "id": "472", "quantity": 5 }  or  { "id": "(O)472", "quantity": 5 }
    /// Buys an item: deducts gold, adds item to inventory.
    /// Optional "price" param to override per-unit cost; otherwise uses the item's default sale price * 2 (shop markup).
    /// </summary>
    private object HandleBuy(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var rawId = GetParam<string>(p, "id");
        var quantity = GetParamOr(p, "quantity", 1);
        var priceOverride = GetParamOr(p, "price", -1);

        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                // Qualify the item ID if needed (e.g. "472" -> "(O)472")
                var qualifiedId = rawId.StartsWith("(") ? rawId : ItemRegistry.QualifyItemId(rawId);
                if (qualifiedId == null)
                {
                    tcs.SetResult(new { ok = false, error = $"Unknown item ID: {rawId}" });
                    return;
                }

                // Create a test item to get its info
                var testItem = ItemRegistry.Create(qualifiedId, 1);
                if (testItem == null)
                {
                    tcs.SetResult(new { ok = false, error = $"Cannot create item: {qualifiedId}" });
                    return;
                }

                // Calculate price: override > default (salePrice * 2 as shop markup)
                int unitPrice = priceOverride >= 0
                    ? priceOverride
                    : (testItem is StardewValley.Object obj ? obj.salePrice() * 2 : 100);
                int totalCost = unitPrice * quantity;

                var farmer = Game1.player;
                if (farmer.Money < totalCost)
                {
                    tcs.SetResult(new { ok = false, error = $"Not enough gold. Need {totalCost}g, have {farmer.Money}g",
                        need = totalCost, have = farmer.Money });
                    return;
                }

                // Check inventory space
                int freeSlots = 0;
                for (int i = 0; i < farmer.MaxItems; i++)
                {
                    if (i >= farmer.Items.Count || farmer.Items[i] == null)
                        freeSlots++;
                }
                if (freeSlots < 1)
                {
                    tcs.SetResult(new { ok = false, error = "Inventory full! Please clear backpack before buying.",
                        freeSlots = 0 });
                    EnqueueAlert("inventory_full", "Cannot buy: inventory is full. Clear backpack first.", "warning", "buy");
                    return;
                }

                // Create the actual item and add to inventory
                var item = ItemRegistry.Create(qualifiedId, quantity);
                farmer.Money -= totalCost;
                farmer.addItemByMenuIfNecessary(item);

                tcs.SetResult(new
                {
                    ok = true,
                    bought = item.Name,
                    quantity,
                    unitPrice,
                    totalCost,
                    remainingGold = farmer.Money
                });
            }
            catch (Exception ex)
            {
                tcs.SetResult(new { ok = false, error = ex.Message });
            }
        });

        return tcs.Task.GetAwaiter().GetResult();
    }

    /// <summary>
    /// POST /sleep
    /// Warps the farmer to their bed and triggers sleep (end of day).
    /// </summary>
    private object HandleSleep()
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                tcs.SetResult(BeginLocalSleep());
            }
            catch (Exception ex)
            {
                tcs.SetResult(new { ok = false, error = ex.Message });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object BeginLocalSleep()
    {
        var farmer = Game1.player;
        var target = ResolveCompanionSleepTarget(farmer);
        bool needsWarp = !ReferenceEquals(farmer.currentLocation, target.Home);
        if (needsWarp)
        {
            Game1.warpFarmer(target.Home.NameOrUniqueName,
                target.BedSpot.X, target.BedSpot.Y, false);
        }

        ScheduleCompanionSleepReady(target.Home, target.BedSpot, target.SharedWithSpouse, 0);
        return new
        {
            ok = true,
            action = "sleep_scheduled",
            home = target.Home.NameOrUniqueName,
            bed = $"{target.BedSpot.X},{target.BedSpot.Y}",
            sharedWithSpouse = target.SharedWithSpouse,
            needsWarp
        };
    }

    private (GameLocation Home, Point BedSpot, bool SharedWithSpouse) ResolveCompanionSleepTarget(Farmer farmer)
    {
        var spouse = GetOnlinePlayerSpouse(farmer);
        if (spouse != null)
        {
            var spouseHomeName = spouse.homeLocation.Value;
            var spouseHome = !string.IsNullOrWhiteSpace(spouseHomeName)
                ? Game1.getLocationFromName(spouseHomeName)
                : Game1.getLocationFromName("FarmHouse");
            if (spouseHome is StardewValley.Locations.FarmHouse spouseFarmHouse)
                return (spouseHome, spouseFarmHouse.GetPlayerBedSpot(), true);
        }

        var homeName = farmer.homeLocation.Value;
        GameLocation? home = !string.IsNullOrWhiteSpace(homeName)
            ? Game1.getLocationFromName(homeName)
            : null;
        if (home == null)
        {
            home = Game1.locations.FirstOrDefault(location =>
                location is StardewValley.Locations.Cabin cabin && cabin.owner == farmer);
        }
        home ??= Game1.getLocationFromName("FarmHouse");
        if (home == null)
            throw new InvalidOperationException("Cannot find companion sleep home");
        var bedSpot = home is StardewValley.Locations.FarmHouse farmHouse
            ? farmHouse.GetPlayerBedSpot()
            : new Point(10, 6);
        return (home, bedSpot, false);
    }

    private Farmer? GetOnlinePlayerSpouse(Farmer farmer)
    {
        var spouseId = farmer.team.GetSpouse(farmer.UniqueMultiplayerID);
        if (!spouseId.HasValue)
            return null;
        return Game1.getOnlineFarmers()
            .FirstOrDefault(candidate => candidate.UniqueMultiplayerID == spouseId.Value);
    }

    private void ScheduleCompanionSleepReady(GameLocation expectedHome, Point bedSpot,
        bool sharedWithSpouse, int attempt)
    {
        DelayedAction.functionAfterDelay(() =>
        {
            var local = Game1.player;
            if (!Context.IsWorldReady || local == null)
            {
                _companionSleepScheduled = false;
                return;
            }
            if (!ReferenceEquals(local.currentLocation, expectedHome))
            {
                if (attempt >= 24)
                {
                    _companionSleepScheduled = false;
                    _companionEvents.Add("companion_sleep_failed", new
                    {
                        reason = "warp_not_stable",
                        expectedHome = expectedHome.NameOrUniqueName,
                        actualHome = local.currentLocation?.NameOrUniqueName,
                        attempts = attempt
                    }, local);
                    return;
                }
                ScheduleCompanionSleepReady(expectedHome, bedSpot, sharedWithSpouse, attempt + 1);
                return;
            }

            local.Position = new Vector2(bedSpot.X, bedSpot.Y) * Game1.tileSize;
            CenterViewportOnFarmer(local);
            local.isInBed.Value = true;
            local.sleptInTemporaryBed.Value = false;
            Game1.netReady.SetLocalReady("sleep", true);
            _companionEvents.Add("companion_sleep_ready", new
            {
                home = expectedHome.NameOrUniqueName,
                bed = new { x = bedSpot.X, y = bedSpot.Y },
                sharedWithSpouse,
                attempts = attempt
            }, local);
        }, 250);
    }

    private void ScheduleMarriedCompanionMorningHome(int attempt)
    {
        DelayedAction.functionAfterDelay(() =>
        {
            if (!Context.IsWorldReady || Game1.player == null || Game1.MasterPlayer == null)
            {
                if (attempt < 20)
                    ScheduleMarriedCompanionMorningHome(attempt + 1);
                return;
            }
            if (!IsLocalCompanionFarmhand() || Game1.eventUp)
                return;
            var local = Game1.player;
            var spouse = GetOnlinePlayerSpouse(local);
            if (spouse == null)
            {
                if (attempt < 20)
                    ScheduleMarriedCompanionMorningHome(attempt + 1);
                return;
            }
            var spouseHomeName = spouse.homeLocation.Value;
            var spouseHome = !string.IsNullOrWhiteSpace(spouseHomeName)
                ? Game1.getLocationFromName(spouseHomeName)
                : Game1.getLocationFromName("FarmHouse");
            if (spouseHome is not StardewValley.Locations.FarmHouse farmHouse
                || ReferenceEquals(local.currentLocation, spouseHome))
                return;
            var bedSpot = farmHouse.GetPlayerBedSpot();
            Game1.warpFarmer(spouseHome.NameOrUniqueName, bedSpot.X + 1, bedSpot.Y, false);
            _companionEvents.Add("companion_moved_home", new
            {
                home = spouseHome.NameOrUniqueName,
                spouse = spouse.Name,
                spawn = new { x = bedSpot.X + 1, y = bedSpot.Y }
            }, local);
        }, attempt == 0 ? 750 : 250);
    }

    /// <summary>
    /// POST /wakeup
    /// After sleeping / new day, walks the farmer out of their cabin to the farm.
    /// Returns current location and position.
    /// </summary>
    private object HandleWakeup()
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var farmer = Game1.player;
            var loc = farmer.currentLocation;

            // Find any warp out of current indoor location
            var warp = loc.warps.FirstOrDefault();
            if (warp != null)
            {
                // Directly warp the farmer - more reliable than walking
                Game1.warpFarmer(warp.TargetName, warp.TargetX, warp.TargetY, false);
                tcs.SetResult(new
                {
                    ok = true,
                    action = "warped",
                    from = loc.Name,
                    target = warp.TargetName,
                    x = warp.TargetX,
                    y = warp.TargetY
                });
            }
            else
            {
                tcs.SetResult(new { ok = true, action = "already_outside", location = loc.Name,
                    x = farmer.TilePoint.X, y = farmer.TilePoint.Y });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    /// <summary>
    /// POST /stop
    /// Cancels current movement.
    /// </summary>
    /// <summary>
    /// POST /queue  [{"action":"move","x":60,"y":17},{"action":"select","name":"Hoe"},{"action":"face","direction":2},{"action":"use"},...]
    /// Executes a sequence of commands automatically. Supported actions: move, face, select, use, interact, wait.
    /// Returns all results when the queue finishes.
    /// <summary>
    /// POST /key  { "key": "confirm" }
    /// Simulates a key press. Used to advance dialogue, confirm menus, skip cutscenes.
    /// Supported keys: confirm (action button), cancel (back/menu), skip (escape)
    /// </summary>
    /// <summary>
    /// POST /warp  { "location": "Beach", "x": 20, "y": 4 }
    /// Teleports the farmer to any game location. If x/y omitted, warps to default entry point.
    /// Common locations: Farm, Town, Beach, Mountain, Forest, Mine, BusStop, Desert, FishShop
    /// </summary>
    private object HandleWarp(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var location = GetParam<string>(p, "location");
        var x = GetParamOr(p, "x", -1);
        var y = GetParamOr(p, "y", -1);

        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        _companionFollower?.SuspendForManualControl();

        var shopLocations = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            { "SeedShop", "FishShop", "Blacksmith", "ScienceHouse", "AnimalShop", "Saloon", "AdventureGuild", "Hospital", "HatShop", "DesertTrade", "QiGemShop" };
        if (shopLocations.Contains(location) && Game1.player.freeSpotsInInventory() == 0)
            return new { ok = false, error = "Inventory full! Clear backpack before going to a shop.", freeSlots = 0 };

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                var targetLoc = Game1.getLocationFromName(location);
                if (targetLoc == null)
                {
                    tcs.SetResult(new { ok = false, error = $"Location '{location}' not found" });
                    return;
                }

                ClearMovementState();

                // If no coordinates given, try to find a reasonable entry point
                if (x < 0 || y < 0)
                {
                    // Use the first warp that targets this location from current map, or default center
                    var farmer = Game1.player;
                    var curWarps = farmer.currentLocation.warps;
                    var matchWarp = curWarps.FirstOrDefault(w => w.TargetName == location);
                    if (matchWarp != null)
                    {
                        Game1.warpFarmer(location, matchWarp.TargetX, matchWarp.TargetY, false);
                    }
                    else
                    {
                        // Default: warp to center-ish of map
                        var mw = targetLoc.Map.DisplayWidth / 64;
                        var mh = targetLoc.Map.DisplayHeight / 64;
                        Game1.warpFarmer(location, mw / 2, mh / 2, false);
                    }
                }
                else
                {
                    var farmer = Game1.player;
                    if (farmer.currentLocation.Name == location)
                    {
                        farmer.Position = new Vector2(x, y) * Game1.tileSize;
                        CenterViewportOnFarmer(farmer);
                    }
                    else
                    {
                        Game1.warpFarmer(location, x, y, false);
                    }
                }

                var f = Game1.player;
                tcs.SetResult(new
                {
                    ok = true,
                    action = "warped",
                    requested = new { location, x, y },
                    actual = new { location = f.currentLocation.Name, x = f.TilePoint.X, y = f.TilePoint.Y }
                });
            }
            catch (Exception ex)
            {
                tcs.SetResult(new { ok = false, error = ex.Message });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    /// <summary>
    /// POST /position { "x": 10, "y": 15 }
    /// Sets the farmer position on the current map and centers the camera.
    /// </summary>
    private object HandlePosition(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var x = GetParam<int>(p, "x");
        var y = GetParam<int>(p, "y");

        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        _companionFollower?.SuspendForManualControl();

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            ClearMovementState();
            var farmer = Game1.player;
            farmer.Position = new Vector2(x, y) * Game1.tileSize;
            CenterViewportOnFarmer(farmer);
            tcs.SetResult(new
            {
                ok = true,
                action = "positioned",
                location = farmer.currentLocation.Name,
                x = farmer.TilePoint.X,
                y = farmer.TilePoint.Y
            });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleKey(HttpListenerContext ctx)
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var p = ReadJson(ctx);
        var key = GetParamOr(p, "key", "confirm");
        var count = GetParamOr(p, "count", 1);

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                for (int i = 0; i < count; i++)
                {
                    switch (key.ToLower())
                    {
                        case "confirm":
                        case "action":
                            if (Game1.currentMinigame != null)
                            {
                                Game1.currentMinigame.receiveKeyPress(Keys.Enter);
                                keybd_event(0x0D, 0, 0, UIntPtr.Zero);
                                System.Threading.Thread.Sleep(50);
                                keybd_event(0x0D, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
                            }
                            else if (Game1.activeClickableMenu is DialogueBox dialogueBox)
                            {
                                var responses = GetDialogueResponses(dialogueBox);
                                if (responses.Count > 0)
                                {
                                    var selected = GetSelectedDialogueResponse(dialogueBox);
                                    TryChooseDialogueResponse(dialogueBox,
                                        selected >= 0 && selected < responses.Count ? selected : 0,
                                        out _, out _);
                                }
                                else
                                {
                                    dialogueBox.receiveLeftClick(0, 0);
                                }
                            }
                            else if (Game1.activeClickableMenu != null)
                            {
                                Game1.activeClickableMenu.receiveLeftClick(
                                    Game1.activeClickableMenu.xPositionOnScreen + Game1.activeClickableMenu.width / 2,
                                    Game1.activeClickableMenu.yPositionOnScreen + Game1.activeClickableMenu.height / 2);
                            }
                            else if (Game1.currentLocation?.currentEvent != null)
                            {
                                Game1.currentLocation.currentEvent.receiveActionPress(0, 0);
                            }
                            else if (Game1.input != null)
                            {
                                Game1.pressActionButton(Game1.input.GetKeyboardState(), Game1.input.GetMouseState(),
                                    Game1.input.GetGamePadState());
                            }
                            break;
                        case "ok":
                            if (Game1.activeClickableMenu != null)
                            {
                                var okBtn = Game1.activeClickableMenu.GetType()
                                    .GetField("okButton", System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Instance)?
                                    .GetValue(Game1.activeClickableMenu) as ClickableTextureComponent;
                                if (okBtn != null)
                                {
                                    Game1.activeClickableMenu.receiveLeftClick(
                                        okBtn.bounds.Center.X, okBtn.bounds.Center.Y);
                                }
                                else
                                {
                                    Game1.activeClickableMenu.exitThisMenu();
                                }
                            }
                            break;
                        case "menu":
                            if (Game1.activeClickableMenu != null)
                                Game1.activeClickableMenu.receiveKeyPress(Keys.Escape);
                            else
                                Game1.activeClickableMenu = new GameMenu();
                            break;
                        case "cancel":
                        case "back":
                            if (Game1.activeClickableMenu != null)
                                Game1.activeClickableMenu.receiveKeyPress(Keys.Escape);
                            else if (Game1.input != null)
                                Game1.pressUseToolButton();
                            break;
                        case "skip":
                        case "escape":
                            if (Game1.currentLocation?.currentEvent != null)
                            {
                                Game1.currentLocation.currentEvent.skipped = true;
                                Game1.currentLocation.currentEvent.skipEvent();
                            }
                            else
                            {
                                Game1.currentMinigame?.receiveKeyPress(Keys.Escape);
                                if (Game1.activeClickableMenu != null)
                                    Game1.activeClickableMenu.receiveKeyPress(Keys.Escape);
                            }
                            break;
                        default:
                            byte? virtualKey = null;
                            if (key.ToLower().StartsWith("f") && int.TryParse(key.Substring(1), out int fNum) && fNum >= 1 && fNum <= 12)
                                virtualKey = (byte)(0x70 + fNum - 1);
                            else if (key.Equals("space", StringComparison.OrdinalIgnoreCase)) virtualKey = 0x20;
                            else if (key.Equals("enter", StringComparison.OrdinalIgnoreCase)) virtualKey = 0x0D;
                            else if (key.Equals("up", StringComparison.OrdinalIgnoreCase)) virtualKey = 0x26;
                            else if (key.Equals("down", StringComparison.OrdinalIgnoreCase)) virtualKey = 0x28;
                            else if (key.Equals("left", StringComparison.OrdinalIgnoreCase)) virtualKey = 0x25;
                            else if (key.Equals("right", StringComparison.OrdinalIgnoreCase)) virtualKey = 0x27;
                            else if (key.Equals("w", StringComparison.OrdinalIgnoreCase)) virtualKey = 0x57;
                            else if (key.Equals("a", StringComparison.OrdinalIgnoreCase)) virtualKey = 0x41;
                            else if (key.Equals("s", StringComparison.OrdinalIgnoreCase)) virtualKey = 0x53;
                            else if (key.Equals("d", StringComparison.OrdinalIgnoreCase)) virtualKey = 0x44;
                            if (virtualKey.HasValue)
                            {
                                if (Game1.currentMinigame != null && Enum.TryParse<Keys>(key, true, out var xnaKey))
                                    Game1.currentMinigame.receiveKeyPress(xnaKey);
                                keybd_event(virtualKey.Value, 0, 0, UIntPtr.Zero);
                                System.Threading.Thread.Sleep(50);
                                keybd_event(virtualKey.Value, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
                            }
                            break;
                    }
                }
                tcs.SetResult(new { ok = true, key, count });
            }
            catch (Exception ex)
            {
                tcs.SetResult(new { ok = false, error = ex.Message });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    /// </summary>
    private object HandleQueue(HttpListenerContext ctx)
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        _companionFollower?.SuspendForManualControl(TimeSpan.FromSeconds(30));

        using var reader = new StreamReader(ctx.Request.InputStream, ctx.Request.ContentEncoding);
        var body = reader.ReadToEnd();
        if (string.IsNullOrWhiteSpace(body))
            throw new InvalidOperationException("Empty command queue");

        var commands = JsonSerializer.Deserialize<List<Dictionary<string, object?>>>(body);
        if (commands == null || commands.Count == 0)
            throw new InvalidOperationException("No commands in queue");

        _commandQueueTcs = new TaskCompletionSource<object>();
        _commandResults.Clear();

        EnqueueMainThread(() =>
        {
            _commandQueue = new Queue<Dictionary<string, object?>>(commands);
            _commandDelay = 0;
            _waitingForMove = false;
        });

        // Wait for all commands to execute (timeout 5 minutes)
        if (_commandQueueTcs.Task.Wait(TimeSpan.FromMinutes(5)))
            return _commandQueueTcs.Task.Result;
        else
            return new { ok = false, error = "Queue execution timed out", executed = _commandResults.Count };
    }

    private object HandleStop()
    {
        _companionFollower?.SuspendForManualControl();
        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            ClearMovementState();
            var farmer = Game1.player;
            tcs.SetResult(new
            {
                ok = true,
                message = "Movement stopped",
                location = farmer.currentLocation.Name,
                x = farmer.TilePoint.X,
                y = farmer.TilePoint.Y
            });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandlePlaceChest(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var cx = GetParam<int>(p, "x");
        var cy = GetParam<int>(p, "y");

        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var loc = Game1.player.currentLocation;
            var tileVec = new Vector2(cx, cy);

            if (loc.objects.ContainsKey(tileVec))
            {
                tcs.SetResult(new { ok = false, error = $"Tile ({cx},{cy}) already has an object" });
                return;
            }

            var chest = new StardewValley.Objects.Chest(true, tileVec);
            loc.objects.Add(tileVec, chest);
            tcs.SetResult(new { ok = true, placed = "Chest", x = cx, y = cy });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleStore(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var cx = GetParam<int>(p, "x");
        var cy = GetParam<int>(p, "y");
        var name = GetParamOr(p, "name", "");
        var keepTools = GetParamOr(p, "keepTools", true);

        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var farmer = Game1.player;
            var loc = farmer.currentLocation;
            var tileVec = new Vector2(cx, cy);

            if (!loc.objects.TryGetValue(tileVec, out var obj) || obj is not StardewValley.Objects.Chest chest)
            {
                tcs.SetResult(new { ok = false, error = $"No chest at ({cx},{cy})" });
                return;
            }

            var stored = new List<object>();
            for (int i = farmer.Items.Count - 1; i >= 0; i--)
            {
                var item = farmer.Items[i];
                if (item == null) continue;
                if (keepTools && item is Tool) continue;
                if (!string.IsNullOrEmpty(name)
                    && !item.Name.Equals(name, StringComparison.OrdinalIgnoreCase))
                    continue;

                var leftover = chest.addItem(item);
                if (leftover == null)
                {
                    stored.Add(new { item = item.Name, count = item.Stack });
                    farmer.Items[i] = null;
                }
                else if (leftover.Stack < item.Stack)
                {
                    stored.Add(new { item = item.Name, count = item.Stack - leftover.Stack });
                    farmer.Items[i] = leftover;
                }
            }

            tcs.SetResult(new { ok = true, stored, chestAt = new { x = cx, y = cy } });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleChest(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var cx = GetParam<int>(p, "x");
        var cy = GetParam<int>(p, "y");

        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var farmer = Game1.player;
            var loc = farmer.currentLocation;
            var tileVec = new Vector2(cx, cy);

            if (!loc.objects.TryGetValue(tileVec, out var obj) || obj is not StardewValley.Objects.Chest chest)
            {
                tcs.SetResult(new { ok = false, error = $"No chest at ({cx},{cy})" });
                return;
            }

            var items = chest.Items
                .Where(i => i != null)
                .Select(i => new { name = i.Name, count = i.Stack })
                .ToList();

            tcs.SetResult(new { ok = true, items, capacity = chest.GetActualCapacity(), used = items.Count });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleHarvest(HttpListenerContext ctx)
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var qs = ctx.Request.QueryString;
        int radius = 15;
        if (int.TryParse(qs["radius"], out var r) && r > 0 && r <= 50)
            radius = r;

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var farmer = Game1.player;
            var loc = farmer.currentLocation;
            int count = 0;

            foreach (var pair in loc.terrainFeatures.Pairs)
            {
                if (pair.Value is HoeDirt dirt && dirt.crop != null && dirt.readyForHarvest())
                {
                    var pos = pair.Key;
                    if (Math.Abs(pos.X - farmer.TilePoint.X) > radius
                        || Math.Abs(pos.Y - farmer.TilePoint.Y) > radius)
                        continue;

                    if (dirt.crop.harvest((int)pos.X, (int)pos.Y, dirt))
                    {
                        dirt.destroyCrop(false);
                        count++;
                    }
                }
            }

            tcs.SetResult(new { ok = true, harvested = count });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleSell(HttpListenerContext ctx)
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var p = ReadJson(ctx);
        var name = GetParamOr(p, "name", "");
        var sellAll = GetParamOr(p, "all", false);

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var farmer = Game1.player;
            var loc = farmer.currentLocation;

            var bin = loc is Farm farm
                ? farm.getShippingBin(farmer)
                : null;

            if (bin == null)
            {
                tcs.SetResult(new { ok = false, error = "No shipping bin found (must be on Farm)" });
                return;
            }

            var sold = new List<object>();
            var keepCategories = new HashSet<int> { -99, -98, -97, -96 }; // tools, rings, boots, weapons

            for (int i = farmer.Items.Count - 1; i >= 0; i--)
            {
                var item = farmer.Items[i];
                if (item == null) continue;
                if (item is Tool) continue;
                if (keepCategories.Contains(item.Category)) continue;

                if (!sellAll && !string.IsNullOrEmpty(name)
                    && !item.Name.Equals(name, StringComparison.OrdinalIgnoreCase))
                    continue;

                if (sellAll && item.Name.Contains("Seeds", StringComparison.OrdinalIgnoreCase))
                    continue;

                var salePrice = item is StardewValley.Object obj ? obj.sellToStorePrice() * item.Stack : 0;
                sold.Add(new { item = item.Name, count = item.Stack, price = salePrice });

                bin.Add(item);
                farmer.Items[i] = null;
            }

            tcs.SetResult(new { ok = true, sold, totalItems = sold.Count });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleRefill()
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var wc = Game1.player.Items.OfType<WateringCan>().FirstOrDefault();
            if (wc == null)
            {
                tcs.SetResult(new { ok = false, error = "No watering can in inventory" });
                return;
            }
            wc.WaterLeft = wc.waterCanMax;
            tcs.SetResult(new { ok = true, water = wc.WaterLeft, max = wc.waterCanMax });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleHeal()
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var f = Game1.player;
            f.health = f.maxHealth;
            f.Stamina = f.MaxStamina;
            tcs.SetResult(new { ok = true, health = f.health, stamina = f.Stamina });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleRipen(HttpListenerContext ctx)
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var qs = ctx.Request.QueryString;
        int radius = 30;
        if (int.TryParse(qs["radius"], out var r) && r > 0 && r <= 50)
            radius = r;

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var farmer = Game1.player;
            var loc = farmer.currentLocation;
            int count = 0;

            foreach (var pair in loc.terrainFeatures.Pairs)
            {
                if (pair.Value is HoeDirt dirt && dirt.crop != null && !dirt.readyForHarvest())
                {
                    var pos = pair.Key;
                    if (Math.Abs(pos.X - farmer.TilePoint.X) <= radius
                        && Math.Abs(pos.Y - farmer.TilePoint.Y) <= radius)
                    {
                        dirt.crop.growCompletely();
                        count++;
                    }
                }
            }

            tcs.SetResult(new { ok = true, ripened = count });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleGive(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var itemId = GetParam<string>(p, "id");
        var count = GetParamOr(p, "count", 1);

        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            var farmer = Game1.player;
            var item = ItemRegistry.Create(itemId, count);
            if (!farmer.couldInventoryAcceptThisItem(item))
            {
                tcs.SetResult(new
                {
                    ok = false,
                    error = "inventory_full",
                    item = item.Name,
                    count,
                    id = itemId,
                    freeSlots = farmer.freeSpotsInInventory()
                });
                return;
            }
            var leftover = farmer.addItemToInventory(item);
            tcs.SetResult(new
            {
                ok = leftover == null,
                given = item.Name,
                count = leftover == null ? count : count - leftover.Stack,
                id = itemId,
                error = leftover == null ? null : "inventory_partial"
            });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleMoney(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var amount = GetParam<int>(p, "amount");

        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            Game1.player.Money += amount;
            tcs.SetResult(new { ok = true, added = amount, total = Game1.player.Money });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandlePause()
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");
        _frozenTime = Game1.timeOfDay;
        _timeFrozen = true;
        return new { ok = true, action = "paused", frozenAt = _frozenTime };
    }

    private object HandleResume()
    {
        _timeFrozen = false;
        return new { ok = true, action = "resumed" };
    }

    private object HandleFishbot(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var action = GetParamOr(p, "action", "toggle"); // on, off, toggle, status

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            bool ok = TryUpdateFishbotAutomation(action, out var enabled, out var error);
            tcs.SetResult(ok
                ? new { ok = true, enabled, error = (string?)null }
                : new { ok = false, enabled, error });
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private bool TrySetFishbotAutomation(bool enabled, out string? error)
    {
        return TryUpdateFishbotAutomation(enabled ? "on" : "off", out _, out error);
    }

    private bool TryUpdateFishbotAutomation(string action, out bool enabled, out string? error)
    {
        enabled = false;
        error = null;
        try
        {
            object? fishbotMod = null;
            var modInfo = Helper.ModRegistry.Get("AdroSlice.Fishbot");
            if (modInfo != null)
            {
                var modInfoType = modInfo.GetType();
                var modProp = modInfoType.GetProperty("Mod",
                    BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance);
                fishbotMod = modProp?.GetValue(modInfo);
                if (fishbotMod == null)
                {
                    var modField = modInfoType.GetField("Mod",
                        BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance);
                    fishbotMod = modField?.GetValue(modInfo);
                }
            }
            if (fishbotMod == null)
            {
                error = "Fishbot mod not found";
                return false;
            }

            var fbType = fishbotMod.GetType();
            var bindingAll = BindingFlags.Public | BindingFlags.NonPublic
                | BindingFlags.Instance | BindingFlags.Static;
            var autoField = fbType.GetField("AutomationEnabled", bindingAll);
            var autoProp = fbType.GetProperty("AutomationEnabled", bindingAll);
            if (autoField == null && autoProp == null)
            {
                var names = string.Join(", ", fbType.GetFields(bindingAll).Select(field => field.Name));
                error = $"AutomationEnabled not found. Fields: {names}";
                return false;
            }

            bool current = autoField != null
                ? (bool)autoField.GetValue(fishbotMod)!
                : (bool)autoProp!.GetValue(fishbotMod)!;
            bool target = action == "toggle" ? !current : action == "on";
            if (action != "status")
            {
                if (autoField != null) autoField.SetValue(fishbotMod, target);
                else autoProp!.SetValue(fishbotMod, target);
                if (target)
                    fbType.GetMethod("StartCasting", bindingAll)?.Invoke(fishbotMod, null);
                else
                    (fbType.GetMethod("reset", bindingAll)
                        ?? fbType.GetMethod("Reset", bindingAll))?.Invoke(fishbotMod, null);
            }
            enabled = action == "status" ? current : target;
            return true;
        }
        catch (Exception ex)
        {
            error = ex.Message;
            return false;
        }
    }

    private object HandleMinigameState()
    {
        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                tcs.SetResult(_prairieKingBot.BuildState());
            }
            catch (Exception ex)
            {
                tcs.SetResult(new { ok = false, error = ex.Message });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleMinigameBot(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var action = GetParamOr(p, "action", "status").ToLowerInvariant();

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                switch (action)
                {
                    case "start":
                        _prairieKingBot.Start();
                        break;
                    case "stop":
                        _prairieKingBot.Stop();
                        break;
                    case "status":
                        break;
                    default:
                        tcs.SetResult(new { ok = false, error = "action must be start, stop, or status" });
                        return;
                }

                tcs.SetResult(new
                {
                    ok = true,
                    active = _prairieKingBot.IsActive,
                    inPrairieKing = PrairieKingBot.IsPrairieKing(Game1.currentMinigame),
                    currentMinigame = Game1.currentMinigame?.GetType().FullName,
                    lastMove = new { x = _prairieKingBot.LastMove.X, y = _prairieKingBot.LastMove.Y },
                    lastError = _prairieKingBot.LastError
                });
            }
            catch (Exception ex)
            {
                tcs.SetResult(new { ok = false, error = ex.Message });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private static IReadOnlyList<Response> GetDialogueResponses(DialogueBox dialogueBox)
    {
        const System.Reflection.BindingFlags members =
            System.Reflection.BindingFlags.Public |
            System.Reflection.BindingFlags.NonPublic |
            System.Reflection.BindingFlags.Instance;

        foreach (var fieldName in new[] { "responses", "dialogueResponses" })
        {
            if (dialogueBox.GetType().GetField(fieldName, members)?.GetValue(dialogueBox)
                is IEnumerable<Response> responses)
            {
                return responses.ToList();
            }
        }

        return Array.Empty<Response>();
    }

    private static bool IsCompanionItemOfferDialogue(DialogueBox dialogueBox, string dialogue,
        IReadOnlyList<Response> responses)
    {
        if (dialogueBox.characterDialogue?.isItemGrabDialogue() == true)
            return true;

        bool hasYes = responses.Any(response =>
            string.Equals(response.responseKey, "Yes", StringComparison.OrdinalIgnoreCase));
        bool hasNo = responses.Any(response =>
            string.Equals(response.responseKey, "No", StringComparison.OrdinalIgnoreCase));
        if (!hasYes || !hasNo || string.IsNullOrWhiteSpace(dialogue))
            return false;

        bool itemOfferWording = (dialogue.Contains("向你提供", StringComparison.Ordinal)
                && dialogue.Contains("你会接受吗", StringComparison.Ordinal))
            || (dialogue.Contains("offers you", StringComparison.OrdinalIgnoreCase)
                && dialogue.Contains("accept", StringComparison.OrdinalIgnoreCase));
        if (!itemOfferWording)
            return false;

        return Game1.getOnlineFarmers().Any(farmer =>
            farmer.UniqueMultiplayerID != Game1.player.UniqueMultiplayerID
            && !string.IsNullOrWhiteSpace(farmer.Name)
            && dialogue.StartsWith(farmer.Name, StringComparison.Ordinal));
    }

    private static IReadOnlyList<ClickableComponent> GetDialogueResponseComponents(DialogueBox dialogueBox)
    {
        const System.Reflection.BindingFlags members =
            System.Reflection.BindingFlags.Public |
            System.Reflection.BindingFlags.NonPublic |
            System.Reflection.BindingFlags.Instance;

        if (dialogueBox.GetType().GetField("responseCC", members)?.GetValue(dialogueBox)
            is IEnumerable<ClickableComponent> components)
        {
            return components.ToList();
        }

        return Array.Empty<ClickableComponent>();
    }

    private static int GetSelectedDialogueResponse(DialogueBox dialogueBox)
    {
        const System.Reflection.BindingFlags members =
            System.Reflection.BindingFlags.Public |
            System.Reflection.BindingFlags.NonPublic |
            System.Reflection.BindingFlags.Instance;

        return dialogueBox.GetType().GetField("selectedResponse", members)?.GetValue(dialogueBox)
            is int selected ? selected : -1;
    }

    private static string BuildMenuFingerprint(IClickableMenu menu)
    {
        var parts = new List<string> { menu.GetType().Name };
        if (menu is DialogueBox dialogueBox)
        {
            try { parts.Add(dialogueBox.getCurrentString() ?? ""); } catch { }
            parts.AddRange(GetDialogueResponses(dialogueBox)
                .Select(response => $"{response.responseKey}:{response.responseText}"));
        }
        else if (menu is ItemGrabMenu itemGrabMenu)
        {
            parts.Add($"source:{itemGrabMenu.source}");
            parts.Add($"held:{itemGrabMenu.heldItem?.QualifiedItemId}:{itemGrabMenu.heldItem?.Stack}");
            parts.AddRange(itemGrabMenu.ItemsToGrabMenu.actualInventory
                .Select((item, index) => $"grab:{index}:{item?.QualifiedItemId}:{item?.Stack}"));
            parts.AddRange(Game1.player.Items
                .Select((item, index) => $"bag:{index}:{item?.QualifiedItemId}:{item?.Stack}"));
        }
        var payload = Encoding.UTF8.GetBytes(string.Join("\n", parts));
        return Convert.ToHexString(SHA256.HashData(payload)).Substring(0, 24);
    }

    private static bool TryChooseDialogueResponse(DialogueBox dialogueBox, int option,
        out Response? selectedResponse, out string? error)
    {
        var responses = GetDialogueResponses(dialogueBox);
        var components = GetDialogueResponseComponents(dialogueBox);

        if (option < 0 || option >= responses.Count)
        {
            selectedResponse = null;
            error = $"Response index {option} out of range; available responses: {responses.Count}";
            return false;
        }

        if (option >= components.Count)
        {
            selectedResponse = null;
            error = $"Response component {option} is unavailable; available components: {components.Count}";
            return false;
        }

        selectedResponse = responses[option];
        var bounds = components[option].bounds;
        dialogueBox.performHoverAction(bounds.Center.X, bounds.Center.Y);
        dialogueBox.receiveLeftClick(bounds.Center.X, bounds.Center.Y);
        error = null;
        return true;
    }

    private object HandleMenu()
    {
        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                var menu = Game1.activeClickableMenu;
                if (menu == null)
                {
                    object? eventInfo = null;
                    if (Game1.currentLocation?.currentEvent != null)
                    {
                        var ev = Game1.currentLocation.currentEvent;
                        eventInfo = new { id = ev.id, skippable = ev.skippable };
                    }
                    tcs.SetResult(new { ok = true, open = false, activeEvent = eventInfo });
                    return;
                }

                var menuType = menu.GetType().Name;
                string? dialogue = null;
                List<object>? responses = null;
                List<object>? shopItems = null;
                List<object>? buttons = null;
                object? itemGrab = null;

                if (menu is DialogueBox db)
                {
                    try { dialogue = db.getCurrentString(); } catch { }

                    var responseCCs = GetDialogueResponseComponents(db);
                    var responseList = GetDialogueResponses(db);

                    if (responseList != null && responseList.Count > 0)
                    {
                        responses = new List<object>();
                        for (int i = 0; i < responseList.Count; i++)
                        {
                            var r = responseList[i];
                            responses.Add(new
                            {
                                index = i,
                                key = r.responseKey,
                                text = r.responseText,
                                bounds = i < responseCCs.Count
                                    ? new { x = responseCCs[i].bounds.X, y = responseCCs[i].bounds.Y,
                                            w = responseCCs[i].bounds.Width, h = responseCCs[i].bounds.Height }
                                    : null
                            });
                        }
                    }
                }
                else if (menu is ShopMenu shop)
                {
                    shopItems = new List<object>();
                    var forSale = shop.forSale;
                    var itemPriceAndStock = shop.itemPriceAndStock;
                    foreach (var item in forSale)
                    {
                        int price = 0;
                        int stock = -1;
                        if (itemPriceAndStock.TryGetValue(item, out var info))
                        {
                            price = info.Price;
                            stock = info.Stock;
                        }
                        shopItems.Add(new
                        {
                            name = item.DisplayName,
                            id = item.QualifiedItemId,
                            price,
                            stock
                        });
                    }
                }
                else if (menu is ItemGrabMenu itemGrabMenu)
                {
                    itemGrab = new
                    {
                        source = GetItemGrabSourceName(itemGrabMenu.source),
                        pending = GetItemGrabPendingItems(itemGrabMenu)
                            .Select(item => CreateCompanionInventorySnapshot(
                                item.Index, item.Item, Game1.player)).ToArray(),
                        held = itemGrabMenu.heldItem == null ? null : CreateCompanionInventorySnapshot(
                            -1, itemGrabMenu.heldItem, Game1.player),
                        inventory = Game1.player.Items.Select((item, index) => item == null
                            ? null
                            : CreateCompanionInventorySnapshot(index, item, Game1.player))
                            .Where(item => item != null)
                            .ToArray()
                    };
                }

                // Collect named buttons via reflection
                buttons = new List<object>();
                foreach (var fieldName in new[] { "okButton", "cancelButton", "backButton",
                    "forwardButton", "upperRightCloseButton", "trashCan" })
                {
                    var field = menu.GetType().GetField(fieldName,
                        System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic |
                        System.Reflection.BindingFlags.Instance);
                    var comp = field?.GetValue(menu) as ClickableComponent;
                    if (comp != null && comp.visible)
                    {
                        buttons.Add(new
                        {
                            name = fieldName,
                            x = comp.bounds.Center.X,
                            y = comp.bounds.Center.Y
                        });
                    }
                }

                tcs.SetResult(new
                {
                    ok = true,
                    open = true,
                    type = menuType,
                    fingerprint = BuildMenuFingerprint(menu),
                    dialogue,
                    responses,
                    shopItems,
                    itemGrab,
                    buttons = buttons.Count > 0 ? buttons : null
                });
            }
            catch (Exception ex)
            {
                tcs.SetResult(new { ok = false, error = ex.Message });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleMenuClick(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var option = GetParamOr(p, "option", -1);
        var expectedFingerprint = GetParamOr(p, "expectedFingerprint", "").Trim();
        var button = GetParamOr(p, "button", "");
        var clickX = GetParamOr(p, "x", -1);
        var clickY = GetParamOr(p, "y", -1);

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                var menu = Game1.activeClickableMenu;
                if (menu == null)
                {
                    tcs.SetResult(new { ok = false, error = "No menu open" });
                    return;
                }

                var currentFingerprint = BuildMenuFingerprint(menu);
                if (!string.IsNullOrWhiteSpace(expectedFingerprint)
                    && !string.Equals(expectedFingerprint, currentFingerprint, StringComparison.Ordinal))
                {
                    tcs.SetResult(new
                    {
                        ok = false,
                        error = "Menu changed before click",
                        expectedFingerprint,
                        currentFingerprint
                    });
                    return;
                }

                if (option >= 0 && menu is DialogueBox db)
                {
                    string? dialogueBefore = null;
                    try { dialogueBefore = db.getCurrentString(); } catch { }

                    if (TryChooseDialogueResponse(db, option, out var response, out var error))
                    {
                        var currentMenu = Game1.activeClickableMenu;
                        string? dialogueAfter = null;
                        if (currentMenu is DialogueBox currentDialogue)
                        {
                            try { dialogueAfter = currentDialogue.getCurrentString(); } catch { }
                        }

                        var advanced = !ReferenceEquals(currentMenu, db)
                            || !string.Equals(dialogueBefore, dialogueAfter, StringComparison.Ordinal);

                        tcs.SetResult(new
                        {
                            ok = true,
                            clicked = "response",
                            option,
                            key = response?.responseKey,
                            text = response?.responseText,
                            fingerprint = currentFingerprint,
                            advanced,
                            verificationPending = !advanced
                        });
                    }
                    else
                    {
                        tcs.SetResult(new { ok = false, error });
                    }
                    return;
                }

                if (button != "")
                {
                    var field = menu.GetType().GetField(button == "ok" ? "okButton" :
                                                        button == "cancel" ? "cancelButton" :
                                                        button == "back" ? "backButton" :
                                                        button == "forward" ? "forwardButton" :
                                                        button == "close" ? "upperRightCloseButton" :
                                                        button,
                        System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic |
                        System.Reflection.BindingFlags.Instance);
                    var comp = field?.GetValue(menu) as ClickableComponent;
                    if (comp != null)
                    {
                        menu.receiveLeftClick(comp.bounds.Center.X, comp.bounds.Center.Y);
                        tcs.SetResult(new { ok = true, clicked = "button", button });
                    }
                    else
                    {
                        tcs.SetResult(new { ok = false, error = $"Button '{button}' not found" });
                    }
                    return;
                }

                if (clickX >= 0 && clickY >= 0)
                {
                    menu.receiveLeftClick(clickX, clickY);
                    tcs.SetResult(new { ok = true, clicked = "position", x = clickX, y = clickY });
                    return;
                }

                menu.receiveLeftClick(
                    menu.xPositionOnScreen + menu.width / 2,
                    menu.yPositionOnScreen + menu.height / 2);
                tcs.SetResult(new { ok = true, clicked = "center" });
            }
            catch (Exception ex)
            {
                tcs.SetResult(new { ok = false, error = ex.Message });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleItemGrabResolve(HttpListenerContext ctx)
    {
        var p = ReadJson(ctx);
        var takeIndex = GetParamOr(p, "takeIndex", -1);
        var discardSlot = GetParamOr(p, "discardSlot", -1);
        var disposition = GetParamOr(p, "disposition", "ship").Trim().ToLowerInvariant();
        var expectedFingerprint = GetParamOr(p, "expectedFingerprint", "").Trim();

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                if (Game1.activeClickableMenu is not ItemGrabMenu menu)
                {
                    tcs.SetResult(new { ok = false, error = "No ItemGrabMenu open" });
                    return;
                }

                var currentFingerprint = BuildMenuFingerprint(menu);
                if (string.IsNullOrWhiteSpace(expectedFingerprint)
                    || !string.Equals(expectedFingerprint, currentFingerprint, StringComparison.Ordinal))
                {
                    tcs.SetResult(new
                    {
                        ok = false,
                        error = "Menu changed before inventory decision",
                        expectedFingerprint,
                        currentFingerprint
                    });
                    return;
                }

                if (menu.heldItem != null)
                {
                    tcs.SetResult(new { ok = false, error = "ItemGrabMenu already has a held item" });
                    return;
                }
                var sourceInventory = menu.ItemsToGrabMenu.actualInventory;
                if (takeIndex < 0 || takeIndex >= sourceInventory.Count || sourceInventory[takeIndex] == null)
                {
                    tcs.SetResult(new { ok = false, error = "Pending item index is unavailable" });
                    return;
                }

                var farmer = Game1.player;
                var pendingItem = sourceInventory[takeIndex]!;
                Item? discardedItem = null;
                if (!farmer.couldInventoryAcceptThisItem(pendingItem))
                {
                    if (discardSlot < 0 || discardSlot >= farmer.Items.Count
                        || farmer.Items[discardSlot] == null)
                    {
                        tcs.SetResult(new { ok = false, error = "A non-empty discard slot is required" });
                        return;
                    }
                    discardedItem = farmer.Items[discardSlot]!;
                    bool allowed = disposition switch
                    {
                        "ship" => discardedItem.canBeShipped(),
                        "trash" => discardedItem.canBeTrashed(),
                        _ => false
                    };
                    if (!allowed)
                    {
                        tcs.SetResult(new
                        {
                            ok = false,
                            error = $"Inventory slot {discardSlot} cannot be {disposition}ped",
                            item = discardedItem.DisplayName
                        });
                        return;
                    }

                    farmer.Items[discardSlot] = null;
                    bool canAcceptAfterDiscard = farmer.couldInventoryAcceptThisItem(pendingItem);
                    farmer.Items[discardSlot] = discardedItem;
                    if (!canAcceptAfterDiscard)
                    {
                        tcs.SetResult(new
                        {
                            ok = false,
                            error = "Discarding one slot is not enough to accept the pending item"
                        });
                        return;
                    }
                }

                if (discardedItem != null)
                {
                    farmer.Items[discardSlot] = null;
                    if (disposition == "ship")
                        Game1.getFarm().getShippingBin(farmer).Add(discardedItem);
                }

                var leftover = farmer.addItemToInventory(pendingItem);
                if (leftover != null)
                {
                    if (discardedItem != null)
                    {
                        if (disposition == "ship")
                            Game1.getFarm().getShippingBin(farmer).Remove(discardedItem);
                        farmer.Items[discardSlot] = discardedItem;
                    }
                    tcs.SetResult(new { ok = false, error = "Pending item did not fit after inventory decision" });
                    return;
                }

                sourceInventory[takeIndex] = null;
                menu.behaviorOnItemGrab?.Invoke(pendingItem, farmer);
                ResetCompanionInventoryRequest();
                _companionNextMenuActionAtUtc = DateTime.UtcNow;
                _companionEvents.Add("companion_inventory_resolved", new
                {
                    took = CreateCompanionInventorySnapshot(takeIndex, pendingItem, farmer),
                    discarded = discardedItem == null ? null : CreateCompanionInventorySnapshot(
                        discardSlot, discardedItem, farmer),
                    disposition = discardedItem == null ? "none" : disposition
                }, farmer);
                tcs.SetResult(new
                {
                    ok = true,
                    fingerprint = currentFingerprint,
                    took = CreateCompanionInventorySnapshot(takeIndex, pendingItem, farmer),
                    discarded = discardedItem == null ? null : CreateCompanionInventorySnapshot(
                        discardSlot, discardedItem, farmer),
                    disposition = discardedItem == null ? "none" : disposition,
                    menuWillClose = menu.areAllItemsTaken()
                });
            }
            catch (Exception ex)
            {
                tcs.SetResult(new { ok = false, error = ex.Message });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleCraft(HttpListenerContext ctx)
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var p = ReadJson(ctx);
        var name = GetParam<string>(p, "name");
        var count = GetParamOr(p, "count", 1);

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                var farmer = Game1.player;
                var recipes = CraftingRecipe.craftingRecipes;
                if (!recipes.ContainsKey(name))
                {
                    var known = farmer.craftingRecipes.Keys.ToList();
                    tcs.SetResult(new { ok = false, error = $"Recipe '{name}' not found",
                        knownRecipes = known });
                    return;
                }

                if (!farmer.craftingRecipes.ContainsKey(name))
                {
                    tcs.SetResult(new { ok = false, error = $"Player hasn't learned recipe '{name}'" });
                    return;
                }

                var recipe = new CraftingRecipe(name, false);
                int crafted = 0;
                var missing = new Dictionary<string, int>();

                for (int i = 0; i < count; i++)
                {
                    if (!recipe.doesFarmerHaveIngredientsInInventory())
                    {
                        foreach (var kvp in recipe.recipeList)
                        {
                            var ingredientId = kvp.Key;
                            var needed = kvp.Value;
                            var have = 0;
                            foreach (var item in farmer.Items)
                            {
                                if (item != null && (item.ParentSheetIndex.ToString() == ingredientId
                                    || item.Category.ToString() == ingredientId))
                                    have += item.Stack;
                            }
                            if (have < needed)
                            {
                                var ingredientName = ingredientId;
                                try { ingredientName = new StardewValley.Object(ingredientId, 1).DisplayName; } catch { }
                                missing[ingredientName] = needed - have;
                            }
                        }
                        break;
                    }
                    recipe.consumeIngredients(null);
                    var product = recipe.createItem();
                    if (!farmer.addItemToInventoryBool(product))
                    {
                        Game1.createItemDebris(product, farmer.getStandingPosition(), farmer.FacingDirection);
                        tcs.SetResult(new { ok = true, crafted = crafted + 1,
                            warning = "Inventory full, item dropped" });
                        return;
                    }
                    crafted++;
                }

                if (crafted == 0)
                    tcs.SetResult(new { ok = false, error = "Missing materials", missing });
                else if (crafted < count)
                    tcs.SetResult(new { ok = true, crafted, requested = count,
                        warning = "Ran out of materials", missing });
                else
                    tcs.SetResult(new { ok = true, crafted });
            }
            catch (Exception ex)
            {
                tcs.SetResult(new { ok = false, error = ex.Message });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleMachines()
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                var loc = Game1.player.currentLocation;
                var machines = new List<object>();

                foreach (var pair in loc.objects.Pairs)
                {
                    var obj = pair.Value;
                    if (!obj.bigCraftable.Value) continue;

                    string status;
                    if (obj.readyForHarvest.Value)
                        status = "ready";
                    else if (obj.heldObject.Value != null || obj.MinutesUntilReady > 0)
                        status = "processing";
                    else
                        status = "empty";

                    var entry = new Dictionary<string, object?>
                    {
                        ["name"] = obj.Name,
                        ["x"] = (int)pair.Key.X,
                        ["y"] = (int)pair.Key.Y,
                        ["status"] = status,
                        ["minutesLeft"] = obj.MinutesUntilReady
                    };

                    if (obj.heldObject.Value != null)
                    {
                        entry["heldItem"] = obj.heldObject.Value.Name;
                        entry["heldItemId"] = obj.heldObject.Value.QualifiedItemId;
                    }

                    machines.Add(entry);
                }

                tcs.SetResult(new
                {
                    ok = true,
                    location = loc.Name,
                    count = machines.Count,
                    machines
                });
            }
            catch (Exception ex)
            {
                tcs.SetResult(new { ok = false, error = ex.Message });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleAnimals()
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                var loc = Game1.player.currentLocation;
                var animals = new List<object>();

                IEnumerable<FarmAnimal>? animalList = null;
                if (loc is Farm farm)
                    animalList = farm.animals.Values;
                else if (loc is AnimalHouse ah)
                    animalList = ah.animals.Values;

                if (animalList != null)
                {
                    foreach (var a in animalList)
                    {
                        animals.Add(new
                        {
                            name = a.Name,
                            type = a.type.Value,
                            x = a.TilePoint.X,
                            y = a.TilePoint.Y,
                            wasPetToday = a.wasPet.Value,
                            friendship = a.friendshipTowardFarmer.Value,
                            happiness = a.happiness.Value,
                            fullness = a.fullness.Value,
                            age = a.age.Value,
                            home = a.home?.indoors.Value?.Name,
                            product = a.currentProduce.Value,
                            productReady = a.currentProduce.Value != null && a.currentProduce.Value != "-1"
                        });
                    }
                }

                tcs.SetResult(new
                {
                    ok = true,
                    location = loc.Name,
                    count = animals.Count,
                    animals
                });
            }
            catch (Exception ex)
            {
                tcs.SetResult(new { ok = false, error = ex.Message });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleScan()
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                var loc = Game1.currentLocation;
                var actions = new List<object>();
                for (int x = 0; x < loc.Map.Layers[0].LayerWidth; x++)
                {
                    for (int y = 0; y < loc.Map.Layers[0].LayerHeight; y++)
                    {
                        string? action = loc.doesTileHaveProperty(x, y, "Action", "Buildings");
                        if (action != null)
                            actions.Add(new { x, y, action });
                    }
                }
                tcs.SetResult(new { ok = true, location = loc.Name, count = actions.Count, actions });
            }
            catch (Exception ex)
            {
                tcs.SetResult(new { ok = false, error = ex.Message });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleFestival()
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                var evt = Game1.CurrentEvent;
                if (evt == null)
                {
                    tcs.SetResult(new { ok = false, error = "No active event" });
                    return;
                }

                var flags = System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic;
                var actors = new List<object>();

                // Get event actors
                var actorsField = evt.GetType().GetField("actors", flags);
                if (actorsField?.GetValue(evt) is IEnumerable<NPC> npcList)
                {
                    foreach (var npc in npcList)
                    {
                        actors.Add(new
                        {
                            name = npc.Name,
                            displayName = npc.displayName,
                            x = npc.TilePoint.X,
                            y = npc.TilePoint.Y
                        });
                    }
                }

                // Check festival name
                string festivalName = "";
                var nameField = evt.GetType().GetField("FestivalName", flags) ?? evt.GetType().GetField("festivalName", flags);
                if (nameField != null)
                    festivalName = nameField.GetValue(evt) as string ?? "";
                var nameProp = evt.GetType().GetProperty("FestivalName", flags);
                if (string.IsNullOrEmpty(festivalName) && nameProp != null)
                    festivalName = nameProp.GetValue(evt) as string ?? "";

                // Check isFestival
                bool isFestival = false;
                var isFestMethod = typeof(Game1).GetMethod("isFestival", flags, null, Type.EmptyTypes, null);
                if (isFestMethod != null)
                    isFestival = (bool?)isFestMethod.Invoke(null, null) ?? false;

                tcs.SetResult(new
                {
                    ok = true,
                    isFestival,
                    festivalName,
                    location = Game1.currentLocation?.Name,
                    actorCount = actors.Count,
                    actors
                });
            }
            catch (Exception ex)
            {
                tcs.SetResult(new { ok = false, error = ex.Message });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleFestivalInteract(HttpListenerContext ctx)
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var body = ReadJson(ctx);
        string targetName = body.ContainsKey("name") ? body["name"].ToString() : "";

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                var evt = Game1.CurrentEvent;
                if (evt == null)
                {
                    tcs.SetResult(new { ok = false, error = "No active event" });
                    return;
                }

                var flags = System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic;
                var actorsField = evt.GetType().GetField("actors", flags);
                if (actorsField?.GetValue(evt) is not IEnumerable<NPC> npcList)
                {
                    tcs.SetResult(new { ok = false, error = "No actors found" });
                    return;
                }

                NPC? target = null;
                foreach (var npc in npcList)
                {
                    if (string.IsNullOrEmpty(targetName) || npc.Name.Equals(targetName, StringComparison.OrdinalIgnoreCase))
                    {
                        target = npc;
                        break;
                    }
                }

                if (target == null)
                {
                    tcs.SetResult(new { ok = false, error = $"Actor '{targetName}' not found" });
                    return;
                }

                // Move player next to NPC and face them
                var farmer = Game1.player;
                farmer.Position = new Vector2(target.TilePoint.X, target.TilePoint.Y + 1) * Game1.tileSize;
                farmer.faceDirection(0); // face up toward NPC

                // Try to trigger NPC action via checkAction
                bool triggered = Game1.currentLocation.checkAction(
                    new xTile.Dimensions.Location(target.TilePoint.X, target.TilePoint.Y),
                    Game1.viewport, farmer);

                if (!triggered)
                {
                    // Fallback: try direct NPC click
                    target.checkAction(farmer, Game1.currentLocation);
                    triggered = true;
                }

                tcs.SetResult(new
                {
                    ok = true,
                    target = target.Name,
                    targetTile = new { x = target.TilePoint.X, y = target.TilePoint.Y },
                    playerTile = new { x = farmer.TilePoint.X, y = farmer.TilePoint.Y },
                    triggered
                });
            }
            catch (Exception ex)
            {
                tcs.SetResult(new { ok = false, error = ex.Message });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private object HandleFestivalAnswer(HttpListenerContext ctx)
    {
        if (!Context.IsWorldReady)
            throw new InvalidOperationException("World not ready");

        var body = ReadJson(ctx);
        int answer = body.ContainsKey("answer") ? Convert.ToInt32(body["answer"]) : 0;
        string key = body.ContainsKey("key") ? body["key"].ToString() : "";

        var tcs = new TaskCompletionSource<object>();
        EnqueueMainThread(() =>
        {
            try
            {
                var evt = Game1.CurrentEvent;
                if (evt == null)
                {
                    tcs.SetResult(new { ok = false, error = "No active event" });
                    return;
                }

                var flags = System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic;

                // Try answerDialogueQuestion
                var answerMethod = evt.GetType().GetMethod("answerDialogueQuestion", flags);
                if (answerMethod != null)
                {
                    var npc = Game1.currentLocation.isCharacterAtTile(Game1.player.GetGrabTile());
                    answerMethod.Invoke(evt, new object?[] { npc, answer.ToString() });
                    tcs.SetResult(new { ok = true, method = "answerDialogueQuestion", answer });
                    return;
                }

                // Fallback: try answerDialogue on the event
                var methods = evt.GetType().GetMethods(flags);
                foreach (var m in methods)
                {
                    if (m.Name.Contains("answer", StringComparison.OrdinalIgnoreCase) ||
                        m.Name.Contains("Answer", StringComparison.OrdinalIgnoreCase))
                    {
                        var parms = m.GetParameters();
                        if (parms.Length >= 1)
                        {
                            try
                            {
                                if (parms[0].ParameterType == typeof(int))
                                    m.Invoke(evt, new object[] { answer });
                                else if (parms[0].ParameterType == typeof(string))
                                    m.Invoke(evt, new object[] { answer.ToString() });
                                tcs.SetResult(new { ok = true, method = m.Name, answer });
                                return;
                            }
                            catch { continue; }
                        }
                    }
                }

                // Fallback: use Game1.currentLocation.answerDialogueAction
                var locMethod = Game1.currentLocation.GetType().GetMethod("answerDialogueAction", flags);
                if (locMethod != null)
                {
                    string actionKey = string.IsNullOrEmpty(key) ? $"festival_{answer}" : key;
                    locMethod.Invoke(Game1.currentLocation, new object[] { actionKey, Array.Empty<string>() });
                    tcs.SetResult(new { ok = true, method = "location.answerDialogueAction", key = actionKey });
                    return;
                }

                tcs.SetResult(new { ok = false, error = "No answer method found" });
            }
            catch (Exception ex)
            {
                tcs.SetResult(new { ok = false, error = ex.Message });
            }
        });
        return tcs.Task.GetAwaiter().GetResult();
    }

    private Vector2 GetFacingTile(Farmer farmer)
    {
        int x = farmer.TilePoint.X;
        int y = farmer.TilePoint.Y;
        return farmer.FacingDirection switch
        {
            0 => new Vector2(x, y - 1),
            1 => new Vector2(x + 1, y),
            2 => new Vector2(x, y + 1),
            3 => new Vector2(x - 1, y),
            _ => new Vector2(x, y)
        };
    }

    // --- Helpers ---

    private void EnqueueMainThread(Action action)
    {
        lock (_queueLock)
        {
            _mainThreadQueue.Enqueue(action);
        }
    }

    /// <summary>
    /// Simple BFS pathfinding on the game map.
    /// </summary>
    private Queue<Point>? FindPath(GameLocation location, Point start, Point end)
    {
        if (start == end) return new Queue<Point>();

        var maxSteps = 500;
        var visited = new HashSet<Point> { start };
        var queue = new Queue<(Point pos, List<Point> path)>();
        queue.Enqueue((start, new List<Point>()));

        int[] dx = { 0, 0, -1, 1 };
        int[] dy = { -1, 1, 0, 0 };

        while (queue.Count > 0 && maxSteps-- > 0)
        {
            var (pos, path) = queue.Dequeue();

            for (int i = 0; i < 4; i++)
            {
                var next = new Point(pos.X + dx[i], pos.Y + dy[i]);

                if (visited.Contains(next)) continue;
                if (!IsTilePassable(location, next)) continue;

                visited.Add(next);
                var newPath = new List<Point>(path) { next };

                if (next == end)
                    return new Queue<Point>(newPath);

                queue.Enqueue((next, newPath));
            }
        }

        // If no path found, return null (caller will fallback to direct walk)
        return null;
    }

    private bool IsTilePassable(GameLocation location, Point tile)
    {
        // Check map bounds
        if (tile.X < 0 || tile.Y < 0) return false;
        var mapWidth = location.Map.DisplayWidth / 64;
        var mapHeight = location.Map.DisplayHeight / 64;
        if (tile.X >= mapWidth || tile.Y >= mapHeight) return false;

        // Use the game's built-in passability check
        var tileVec = new Vector2(tile.X, tile.Y);
        return location.isTilePassable(tileVec);
    }
}
