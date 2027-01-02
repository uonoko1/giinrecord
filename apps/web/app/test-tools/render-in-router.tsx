import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";

/** 画面の部品は履歴の場所を読む（`lib/kept.ts`）ので、ルーターの中で描く。 */
export const renderInRouter = (ui: ReactElement) => render(ui, { wrapper: MemoryRouter });

export const markupInRouter = (ui: ReactElement) => renderToStaticMarkup(<MemoryRouter>{ui}</MemoryRouter>);
