using System;
using System.Collections.Generic;
using System.Linq;
using StardewValley;

namespace NagiBridge;

internal sealed record HouseholdMoveSnapshot(string id, string name, int count, string label,
    string location, int x, int y);

internal sealed record HouseholdSkipSnapshot(string id, string name, int count, string reason,
    string label);

internal sealed record HouseholdOrganizeResult(HouseholdMoveSnapshot[] moved,
    HouseholdSkipSnapshot[] skipped, int movedStacks, int movedItems, int remainingStacks);

internal sealed record HouseholdWithdrawSource(string id, string name, int count, string label,
    string location, int x, int y);

internal sealed record HouseholdWithdrawResult(string query, int requested, int available, int moved,
    int remaining, bool inventoryFull, HouseholdWithdrawSource[] sources);

internal sealed class HouseholdInventoryService
{
    private readonly HouseholdCatalog _catalog;

    public HouseholdInventoryService(HouseholdCatalog catalog)
    {
        _catalog = catalog;
    }

    public HouseholdOrganizeResult Organize(Farmer farmer)
    {
        var targets = _catalog.Scan()
            .Select(entry => new
            {
                entry.Location,
                entry.Tile,
                entry.Chest,
                Label = _catalog.GetLabel(entry.Chest)
            })
            .Where(entry => !string.IsNullOrWhiteSpace(entry.Label))
            .SelectMany(entry => HouseholdRules.ExpandTargetLabels(entry.Label).Select(label => new
            {
                entry.Location,
                entry.Tile,
                entry.Chest,
                Label = label
            }))
            .GroupBy(entry => entry.Label, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group
                .OrderBy(entry => entry.Location.NameOrUniqueName, StringComparer.Ordinal)
                .ThenBy(entry => entry.Tile.Y)
                .ThenBy(entry => entry.Tile.X)
                .ToArray(), StringComparer.OrdinalIgnoreCase);

        var moved = new List<HouseholdMoveSnapshot>();
        var skipped = new List<HouseholdSkipSnapshot>();
        for (int slot = farmer.Items.Count - 1; slot >= 0; slot--)
        {
            var item = farmer.Items[slot];
            if (item == null || HouseholdRules.ShouldKeepInPlayerInventory(item))
                continue;

            string label = HouseholdRules.ResolveLabel(item);
            if (!targets.TryGetValue(label, out var destinationChests) || destinationChests.Length == 0)
            {
                skipped.Add(new HouseholdSkipSnapshot(item.QualifiedItemId, item.DisplayName,
                    item.Stack, "destination_missing", label));
                continue;
            }

            Item? remaining = item;
            foreach (var destination in destinationChests)
            {
                if (remaining == null)
                    break;
                int before = remaining.Stack;
                var leftover = destination.Chest.addItem(remaining);
                int accepted = before - (leftover?.Stack ?? 0);
                if (accepted > 0)
                {
                    moved.Add(new HouseholdMoveSnapshot(item.QualifiedItemId, item.DisplayName,
                        accepted, label, destination.Location.NameOrUniqueName,
                        (int)destination.Tile.X, (int)destination.Tile.Y));
                }
                remaining = leftover;
            }

            farmer.Items[slot] = remaining;
            if (remaining != null)
            {
                skipped.Add(new HouseholdSkipSnapshot(remaining.QualifiedItemId, remaining.DisplayName,
                    remaining.Stack, "destination_full", label));
            }
        }

        int movedItems = moved.Sum(entry => entry.count);
        int remainingStacks = farmer.Items.Count(item => item != null
            && !HouseholdRules.ShouldKeepInPlayerInventory(item));
        return new HouseholdOrganizeResult(moved.ToArray(), skipped.ToArray(), moved.Count,
            movedItems, remainingStacks);
    }

    public HouseholdWithdrawResult Withdraw(Farmer farmer, string query, int requested)
    {
        var candidates = _catalog.Scan()
            .Where(entry => !string.IsNullOrWhiteSpace(_catalog.GetLabel(entry.Chest)))
            .SelectMany(entry => entry.Chest.Items
                .Where(item => item != null && HouseholdRules.MatchesQuery(item, query))
                .Select(item => new
                {
                    entry.Location,
                    entry.Tile,
                    entry.Chest,
                    Item = item!,
                    Label = _catalog.GetLabel(entry.Chest),
                    Exact = HouseholdRules.IsExactQuery(item!, query)
                }))
            .OrderByDescending(entry => entry.Exact)
            .ThenBy(entry => entry.Label, StringComparer.Ordinal)
            .ThenBy(entry => entry.Location.NameOrUniqueName, StringComparer.Ordinal)
            .ThenBy(entry => entry.Tile.Y)
            .ThenBy(entry => entry.Tile.X)
            .ToList();

        int available = candidates.Sum(entry => entry.Item.Stack);
        int remaining = requested;
        int moved = 0;
        var sources = new List<HouseholdWithdrawSource>();

        foreach (var candidate in candidates)
        {
            if (remaining <= 0)
                break;
            int wanted = Math.Min(remaining, candidate.Item.Stack);
            var transfer = candidate.Item.getOne();
            transfer.Stack = wanted;
            var leftover = farmer.addItemToInventory(transfer);
            int accepted = wanted - (leftover?.Stack ?? 0);
            if (accepted <= 0)
                break;

            candidate.Item.Stack -= accepted;
            if (candidate.Item.Stack <= 0)
                candidate.Chest.Items.Remove(candidate.Item);
            moved += accepted;
            remaining -= accepted;
            sources.Add(new HouseholdWithdrawSource(
                candidate.Item.QualifiedItemId,
                candidate.Item.DisplayName,
                accepted,
                candidate.Label,
                candidate.Location.NameOrUniqueName,
                (int)candidate.Tile.X,
                (int)candidate.Tile.Y));

            if (leftover != null)
                break;
        }

        return new HouseholdWithdrawResult(
            query,
            requested,
            available,
            moved,
            requested - moved,
            moved < Math.Min(requested, available),
            sources.ToArray());
    }
}
