/*
This file is part of the Notesnook project (https://notesnook.com/)

Copyright (C) 2023 Streetwriters (Private) Limited

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <http://www.gnu.org/licenses/>.
*/

import { arrayMove } from "@dnd-kit/sortable";
import type { ToolId } from "@notesnook/editor";

type TreeNodeType = "group" | "item";
type BaseTreeNode<Type extends TreeNodeType> = {
  type: Type;
  id: string;
  title: string;
  depth: number;
};

export type Subgroup = BaseTreeNode<"group"> & {
  collapsed?: boolean;
};

export type Group = BaseTreeNode<"group">;

export type Item = BaseTreeNode<"item"> & {
  toolId: ToolId;
  icon: string;
  collapsed?: boolean;
};

export type TreeNode = Group | Item | Subgroup;

export function moveItem(
  items: TreeNode[],
  fromId: string,
  toId: string
): TreeNode[] {
  const fromIndex = items.findIndex((i) => i.id === fromId);
  const toIndex = items.findIndex((i) => i.id === toId);

  const fromItem = items[fromIndex];
  const toItem = items[toIndex];

  if (!fromItem || !isItem(fromItem)) return items;

  const movingToGroup = isGroup(toItem) || isSubgroup(toItem);

  // calculate the correct depth based on where the item is being moved
  if (movingToGroup) {
    // if moving to a group/subgroup, set depth to group's depth + 1
    fromItem.depth = toItem.depth + 1;
  } else {
    // if moving to another item, set depth to match the target item's depth
    fromItem.depth = toItem.depth;
  }

  const newArray = arrayMove(items, fromIndex, toIndex);

  // do not allow moving an item if there's no group over it
  const itemGroup = getItemGroup(newArray, fromItem);
  if (!isGroup(itemGroup) && !isSubgroup(itemGroup)) return items;

  return newArray;
}

export function isSubgroup(item: TreeNode): item is Subgroup {
  return item.type === "group" && item.depth > 0;
}

export function isGroup(item: TreeNode): item is Group {
  return item.type === "group" && item.depth === 0;
}

export function isItem(item: TreeNode): item is Item {
  return item.type === "item";
}

export function getItemGroup(items: TreeNode[], item: TreeNode) {
  const index = items.findIndex((i) => i.id === item.id);
  for (let i = index; i >= 0; --i) {
    const item = items[i];
    if (isGroup(item) || isSubgroup(item)) return item;
  }
  return items[0];
}
