using System;
using System.Collections.Generic;
using StardewValley;
using StardewValley.Objects;
using StardewValley.Tools;

namespace NagiBridge;

internal static class HouseholdRules
{
    public const string RawLabel = "基础原料·矿业";
    public const string SeedLabel = "种子·肥料";
    public const string CropLabel = "作物·花卉·采集";
    public const string AnimalLabel = "动物·畜牧产品";
    public const string ProcessedLabel = "加工品·料理补给";
    public const string MiscLabel = "工具·机器杂项";
    public const string EquipmentLabel = "装备·服饰";
    public const string CollectionLabel = "古物·矿物收藏";
    public const string FishLabel = "鱼类·水产鱼饵";
    public const string LegacyFarmLabel = "农务·种子采集";
    public const string LegacyCollectionLabel = "苏苏的收藏品";

    public static bool ShouldKeepInPlayerInventory(Item item)
    {
        return item is Tool
            || item is SpecialItem
            || item.HasContextTag("quest_item");
    }

    public static string ResolveLabel(Item item)
    {
        int category = item.Category;
        string id = item.QualifiedItemId;
        if (item is Ring or Boots or Hat or Clothing or MeleeWeapon)
            return EquipmentLabel;
        if (item.HasContextTag("museum_donatable") || category is -2 or -12)
            return CollectionLabel;
        if (id == "(O)812"
            || category is -4 or -21 or -22 or -23
            || item.HasContextTag("category_fish")
            || item.HasContextTag("category_bait")
            || item.HasContextTag("category_tackle"))
        {
            return FishLabel;
        }
        if (category is -5 or -6 or -14
            || item.HasContextTag("egg_item")
            || item.HasContextTag("milk_item")
            || item.HasContextTag("wool_item"))
        {
            return AnimalLabel;
        }
        if (category is -7 or -25 or -26 or -27
            || item.HasContextTag("artisan_good"))
        {
            return ProcessedLabel;
        }
        if (category is -19 or -74
            || item.HasContextTag("category_seeds")
            || item.HasContextTag("category_fertilizer"))
        {
            return SeedLabel;
        }
        if (category is -75 or -79 or -80 or -81)
            return CropLabel;
        if (category is -8 or -15 or -16 or -28
            || id is "(O)92" or "(O)330" or "(O)388" or "(O)390" or "(O)709" or "(O)771" or "(O)Moss")
        {
            return RawLabel;
        }
        return MiscLabel;
    }

    public static IEnumerable<string> ExpandTargetLabels(string label)
    {
        yield return label;
        if (string.Equals(label, LegacyFarmLabel, StringComparison.OrdinalIgnoreCase))
        {
            yield return SeedLabel;
            yield return CropLabel;
        }
        else if (string.Equals(label, LegacyCollectionLabel, StringComparison.OrdinalIgnoreCase))
        {
            yield return EquipmentLabel;
            yield return CollectionLabel;
        }
    }

    public static bool MatchesQuery(Item item, string query)
    {
        return item.Name.Contains(query, StringComparison.OrdinalIgnoreCase)
            || item.DisplayName.Contains(query, StringComparison.OrdinalIgnoreCase)
            || item.QualifiedItemId.Contains(query, StringComparison.OrdinalIgnoreCase);
    }

    public static bool IsExactQuery(Item item, string query)
    {
        return item.Name.Equals(query, StringComparison.OrdinalIgnoreCase)
            || item.DisplayName.Equals(query, StringComparison.OrdinalIgnoreCase)
            || item.QualifiedItemId.Equals(query, StringComparison.OrdinalIgnoreCase);
    }
}
