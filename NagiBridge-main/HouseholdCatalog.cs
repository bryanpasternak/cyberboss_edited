using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Buildings;
using StardewValley.Objects;

namespace NagiBridge;

internal sealed record HouseholdItemSnapshot(string id, string name, int count);

internal sealed record HouseholdChestSnapshot(string location, int x, int y, string label,
    string chestType, string chestId, int capacity, int usedSlots, HouseholdItemSnapshot[] items);

internal sealed record HouseholdChestEntry(GameLocation Location, Vector2 Tile, Chest Chest);

internal sealed class HouseholdCatalog
{
    public const string ChestLabelKey = "NagiBridge/HouseholdName";

    public HouseholdChestSnapshot[] List(string? query = null)
    {
        return Scan()
            .Select(entry => BuildSnapshot(entry.Location, entry.Tile, entry.Chest, query))
            .Where(entry => string.IsNullOrWhiteSpace(query) || entry.items.Length > 0)
            .OrderBy(entry => entry.location, StringComparer.Ordinal)
            .ThenBy(entry => entry.label, StringComparer.Ordinal)
            .ThenBy(entry => entry.y)
            .ThenBy(entry => entry.x)
            .ToArray();
    }

    public IEnumerable<HouseholdChestEntry> Scan()
    {
        var seenLocations = new HashSet<string>(StringComparer.Ordinal);
        var locations = new List<GameLocation>();
        void AddLocation(GameLocation? location)
        {
            if (location == null)
                return;
            var key = location.NameOrUniqueName;
            if (seenLocations.Add(key))
                locations.Add(location);
        }

        foreach (var location in Game1.locations)
        {
            AddLocation(location);
            if (location is Farm farm)
            {
                foreach (var building in farm.buildings)
                {
                    if (building.HasIndoors())
                        AddLocation(building.GetIndoors());
                }
            }
        }

        foreach (var location in locations)
        {
            foreach (var pair in location.objects.Pairs)
            {
                if (pair.Value is Chest chest)
                    yield return new HouseholdChestEntry(location, pair.Key, chest);
            }
        }
    }

    public string GetLabel(Chest chest)
    {
        return chest.modData.TryGetValue(ChestLabelKey, out var label)
            ? label ?? ""
            : "";
    }

    private HouseholdChestSnapshot BuildSnapshot(GameLocation location, Vector2 tile,
        Chest chest, string? query)
    {
        bool Matches(Item item)
        {
            if (string.IsNullOrWhiteSpace(query))
                return true;
            return HouseholdRules.MatchesQuery(item, query);
        }

        var items = chest.Items
            .Where(item => item != null && Matches(item))
            .GroupBy(item => new { item.QualifiedItemId, item.DisplayName })
            .Select(group => new HouseholdItemSnapshot(
                group.Key.QualifiedItemId,
                group.Key.DisplayName,
                group.Sum(item => item.Stack)))
            .OrderBy(item => item.name, StringComparer.OrdinalIgnoreCase)
            .ToArray();
        return new HouseholdChestSnapshot(
            location.NameOrUniqueName,
            (int)tile.X,
            (int)tile.Y,
            GetLabel(chest),
            chest.DisplayName,
            chest.QualifiedItemId,
            chest.GetActualCapacity(),
            chest.Items.Count(item => item != null),
            items);
    }
}
