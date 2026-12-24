"use client";

import { useStaticSearch } from "fumadocs-core/search/client";
import type { DefaultSearchDialogProps } from "fumadocs-ui/components/dialog/search-default";
import {
  SearchDialog,
  SearchDialogClose,
  SearchDialogContent,
  SearchDialogHeader,
  SearchDialogIcon,
  SearchDialogInput,
  SearchDialogList,
  SearchDialogOverlay,
} from "fumadocs-ui/components/dialog/search";

export function StaticSearchDialog({ links, ...props }: DefaultSearchDialogProps) {
  const search = useStaticSearch();
  const defaults = links?.map(([content, url]) => ({
    type: "page" as const,
    id: url,
    content,
    url,
  }));
  return (
    <SearchDialog {...props} {...search}>
      <SearchDialogOverlay />
      <SearchDialogContent>
        <SearchDialogHeader>
          <SearchDialogIcon />
          <SearchDialogInput />
          <SearchDialogClose />
        </SearchDialogHeader>
        <SearchDialogList defaultItems={defaults} />
      </SearchDialogContent>
    </SearchDialog>
  );
}
