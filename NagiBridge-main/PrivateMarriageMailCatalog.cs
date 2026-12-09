#nullable enable

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace NagiBridge;

public sealed class PrivateMarriageMailTrigger
{
    public int? Year { get; set; }
    public string? Season { get; set; }
    public int? DayOfMonth { get; set; }
    public string? Weather { get; set; }
    public string? Location { get; set; }
    public bool? Married { get; set; }
}

public sealed class PrivateMarriageMailPolicy
{
    public bool Once { get; set; } = true;
}

public sealed class PrivateMarriageMailPayload
{
    public string? Sender { get; set; }
    public string? Title { get; set; }
    public string? Text { get; set; }
}

public sealed class PrivateMarriageMailDelivery
{
    public string? Kind { get; set; }
    public PrivateMarriageMailPayload? Payload { get; set; }
}

public sealed class PrivateMarriageMailDefinition
{
    public string? Id { get; set; }
    public bool Enabled { get; set; } = true;
    public int Priority { get; set; }
    public PrivateMarriageMailTrigger? When { get; set; }
    public PrivateMarriageMailPolicy? Policy { get; set; }
    public PrivateMarriageMailDelivery? Delivery { get; set; }
    public List<string>? LegacyMailIds { get; set; }
    public List<string>? LegacyOpenedMailIds { get; set; }
}

public sealed class PrivateMarriageMailFile
{
    public int Version { get; set; } = 1;
    public string? SpouseName { get; set; }
    public List<PrivateMarriageMailDefinition>? Surprises { get; set; }
}

public sealed record PrivateMarriageMailEntry(
    string Id,
    string MailId,
    int Priority,
    string Sender,
    string Title,
    string Text,
    bool Once,
    IReadOnlyList<string> LegacyMailIds,
    IReadOnlyList<string> LegacyOpenedMailIds,
    PrivateMarriageMailTrigger Trigger)
{
    public bool Matches(int year, string season, int dayOfMonth, string weather, string location, bool married)
    {
        if (Trigger.Year.HasValue && Trigger.Year.Value != year) return false;
        if (!MatchesText(Trigger.Season, season)) return false;
        if (Trigger.DayOfMonth.HasValue && Trigger.DayOfMonth.Value != dayOfMonth) return false;
        if (!MatchesText(Trigger.Weather, weather)) return false;
        if (!MatchesText(Trigger.Location, location)) return false;
        if (Trigger.Married.HasValue && Trigger.Married.Value != married) return false;
        return true;
    }

    private static bool MatchesText(string? expected, string actual)
    {
        var normalizedExpected = Normalize(expected);
        return normalizedExpected.Length == 0 || normalizedExpected == Normalize(actual);
    }

    private static string Normalize(string? value) => (value ?? "").Trim().ToLowerInvariant();
}

public sealed class PrivateMarriageMailCatalog
{
    public const string MailIdPrefix = "nagi_private_marriage_";

    public PrivateMarriageMailCatalog(string spouseName, IReadOnlyList<PrivateMarriageMailEntry> entries)
    {
        SpouseName = RequireText(spouseName, "Private marriage spouse name", 100);
        Entries = entries ?? throw new ArgumentNullException(nameof(entries));
    }

    public string SpouseName { get; }
    public IReadOnlyList<PrivateMarriageMailEntry> Entries { get; }

    public static PrivateMarriageMailCatalog Load(string path)
    {
        if (string.IsNullOrWhiteSpace(path))
            throw new InvalidDataException("Private marriage mail content path is required");
        var raw = File.ReadAllText(path, Encoding.UTF8);
        var options = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
        var file = JsonSerializer.Deserialize<PrivateMarriageMailFile>(raw, options)
            ?? throw new InvalidDataException("Private marriage mail content is empty");
        if (file.Version != 1)
            throw new InvalidDataException("Private marriage mail content version must be 1");

        var seen = new HashSet<string>(StringComparer.Ordinal);
        var entries = new List<PrivateMarriageMailEntry>();
        foreach (var definition in file.Surprises ?? new List<PrivateMarriageMailDefinition>())
        {
            if (!definition.Enabled) continue;
            var id = RequireText(definition.Id, "Private marriage mail id", 200);
            if (!seen.Add(id))
                throw new InvalidDataException($"Duplicate private marriage mail id: {id}");
            if (!string.Equals(definition.Delivery?.Kind?.Trim(), "mail", StringComparison.OrdinalIgnoreCase))
                continue;
            var payload = definition.Delivery?.Payload
                ?? throw new InvalidDataException($"Private marriage mail payload is missing: {id}");
            var policy = definition.Policy ?? new PrivateMarriageMailPolicy();
            entries.Add(new PrivateMarriageMailEntry(
                id,
                CreateStableMailId(id),
                Math.Max(0, definition.Priority),
                NormalizeText(payload.Sender) is { Length: > 0 } sender ? sender : "卫见衡",
                NormalizeText(payload.Title),
                RequireText(payload.Text, $"Private marriage mail text ({id})", 20_000),
                policy.Once,
                NormalizeLegacyMailIds(definition.LegacyMailIds, id),
                NormalizeLegacyMailIds(definition.LegacyOpenedMailIds, id),
                definition.When ?? new PrivateMarriageMailTrigger()));
        }

        return new PrivateMarriageMailCatalog(
            RequireText(file.SpouseName, "Private marriage spouse name", 100),
            entries.OrderByDescending(entry => entry.Priority).ThenBy(entry => entry.Id, StringComparer.Ordinal).ToArray());
    }

    public PrivateMarriageMailEntry? FindByMailId(string? mailId) => Entries
        .FirstOrDefault(entry => string.Equals(entry.MailId, mailId, StringComparison.Ordinal)
            || entry.LegacyMailIds.Contains(mailId ?? "", StringComparer.Ordinal)
            || entry.LegacyOpenedMailIds.Contains(mailId ?? "", StringComparer.Ordinal));

    public static string CreateStableMailId(string id)
    {
        var normalized = RequireText(id, "Private marriage mail id", 200);
        var digest = SHA256.HashData(Encoding.UTF8.GetBytes(normalized));
        return MailIdPrefix + Convert.ToHexString(digest).ToLowerInvariant()[..32];
    }

    private static string RequireText(string? value, string label, int maxLength)
    {
        var normalized = NormalizeText(value);
        if (normalized.Length == 0) throw new InvalidDataException($"{label} is required");
        if (normalized.Length > maxLength) throw new InvalidDataException($"{label} is too long");
        return normalized;
    }

    private static IReadOnlyList<string> NormalizeLegacyMailIds(IEnumerable<string>? values, string id)
    {
        var result = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var value in values ?? Array.Empty<string>())
        {
            var normalized = RequireText(value, $"Legacy private marriage mail id ({id})", 100);
            if (!normalized.All(ch => char.IsLetterOrDigit(ch) || ch == '_' || ch == '-'))
                throw new InvalidDataException($"Legacy private marriage mail id contains invalid characters: {normalized}");
            if (seen.Add(normalized)) result.Add(normalized);
        }
        return result;
    }

    private static string NormalizeText(string? value) => (value ?? "").Trim();
}
