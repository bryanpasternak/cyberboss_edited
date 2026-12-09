#nullable enable

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;

namespace NagiBridge;

public sealed class CompanionMailEntry
{
    public CompanionMailEntry(string mailId, string sender, string title, string text, string deliveryKey)
    {
        MailId = mailId;
        Sender = sender;
        Title = title;
        Text = text;
        DeliveryKey = deliveryKey;
    }

    public string MailId { get; }
    public string Sender { get; }
    public string Title { get; }
    public string Text { get; }
    public string DeliveryKey { get; }
}

public sealed class CompanionMailRegistration
{
    public CompanionMailRegistration(CompanionMailEntry entry, bool duplicate)
    {
        Entry = entry;
        Duplicate = duplicate;
    }

    public CompanionMailEntry Entry { get; }
    public bool Duplicate { get; }
}

/// <summary>
/// In-memory custom mail bodies for the active local save. Entries reset when the mod returns to title.
/// This registry never queues mail and never writes private content to disk.
/// </summary>
public sealed class CompanionMailRegistry
{
    private static readonly Regex ValidMailId = new("^[A-Za-z0-9_-]+$", RegexOptions.CultureInvariant);
    private readonly object _gate = new();
    private readonly Dictionary<string, CompanionMailEntry> _entries = new(StringComparer.Ordinal);

    public CompanionMailRegistration Register(
        string? mailId,
        string? sender,
        string? title,
        string? text,
        string? deliveryKey)
    {
        var entry = new CompanionMailEntry(
            RequireMailId(mailId),
            Normalize(sender, 100, "Mail sender"),
            Normalize(title, 200, "Mail title"),
            RequireText(text, 20_000, "Mail text"),
            RequireText(deliveryKey, 500, "Mail delivery key"));

        lock (_gate)
        {
            if (_entries.TryGetValue(entry.MailId, out var existing))
            {
                if (!SameContent(existing, entry))
                    throw new InvalidOperationException($"Mail ID '{entry.MailId}' is already registered with different content");
                return new CompanionMailRegistration(existing, true);
            }

            _entries.Add(entry.MailId, entry);
            return new CompanionMailRegistration(entry, false);
        }
    }

    public IReadOnlyList<CompanionMailEntry> Snapshot()
    {
        lock (_gate)
            return _entries.Values.OrderBy(entry => entry.MailId, StringComparer.Ordinal).ToArray();
    }

    public IReadOnlyList<string> RegisteredIds()
    {
        lock (_gate)
            return _entries.Keys.OrderBy(id => id, StringComparer.Ordinal).ToArray();
    }

    public bool Contains(string? mailId)
    {
        if (string.IsNullOrWhiteSpace(mailId))
            return false;
        lock (_gate)
            return _entries.ContainsKey(mailId.Trim());
    }

    /// <summary>
    /// Projects the current in-memory registrations into a Data/Mail-like dictionary.
    /// Callers own the asset lifecycle; clearing the registry affects the next projection,
    /// while an already projected dictionary remains unchanged until its cache is reloaded.
    /// </summary>
    public int ProjectInto(IDictionary<string, string> mail)
    {
        if (mail == null)
            throw new ArgumentNullException(nameof(mail));

        var entries = Snapshot();
        foreach (var entry in entries)
            mail[entry.MailId] = RenderGameMail(entry);
        return entries.Count;
    }

    public bool Clear()
    {
        lock (_gate)
        {
            if (_entries.Count == 0)
                return false;
            _entries.Clear();
            return true;
        }
    }

    public static string RenderGameMail(CompanionMailEntry entry)
    {
        if (entry == null)
            throw new ArgumentNullException(nameof(entry));
        var body = ToGameLines(entry.Text);
        if (entry.Sender.Length > 0)
            body += $"^^-{ToGameLines(entry.Sender)}";
        if (entry.Title.Length > 0)
            body += $"[#]{ToGameLines(entry.Title)}";
        return body;
    }

    private static bool SameContent(CompanionMailEntry left, CompanionMailEntry right)
    {
        return left.MailId == right.MailId
            && left.Sender == right.Sender
            && left.Title == right.Title
            && left.Text == right.Text
            && left.DeliveryKey == right.DeliveryKey;
    }

    private static string RequireMailId(string? value)
    {
        var normalized = RequireText(value, 100, "Mail ID");
        if (!ValidMailId.IsMatch(normalized))
            throw new InvalidOperationException("Mail ID may contain only letters, numbers, underscores, and hyphens");
        return normalized;
    }

    private static string RequireText(string? value, int maxLength, string label)
    {
        var normalized = Normalize(value, maxLength, label);
        if (normalized.Length == 0)
            throw new InvalidOperationException($"{label} is required");
        return normalized;
    }

    private static string Normalize(string? value, int maxLength, string label)
    {
        var normalized = value?.Trim() ?? "";
        if (normalized.Length > maxLength)
            throw new InvalidOperationException($"{label} is too long");
        return normalized;
    }

    private static string ToGameLines(string value)
    {
        return value.Replace("\r\n", "\n", StringComparison.Ordinal)
            .Replace('\r', '\n')
            .Replace("\n", "^", StringComparison.Ordinal);
    }
}
