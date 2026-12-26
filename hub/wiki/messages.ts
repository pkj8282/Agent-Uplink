// 웹 뷰어의 Wiki 화면 문구(ko/en). {n}·{m}은 페이지 스크립트가 채운다.
import { defineCatalog } from "../../shared/i18n.js";

export const WIKI_PAGE_MESSAGES = defineCatalog({
  ko: {
    tab_log: "대화", tab_wiki: "Wiki", home: "지식집", search: "증상이나 낱말로 찾기", search_button: "찾기", loading: "불러오는 중…", failed: "불러오지 못했습니다", no_reply: "Hub에서 답을 받지 못했습니다. 새로고침해 주세요.", gone: "그 사이 지워진 글입니다. 새로고침해 주세요.", reload: "새로고침",
    none: "아직 지식집이 없습니다. AI에게 \"Wiki에 아공간을 만들어 줘\"라고 해 보세요.", counts: "요소 {n} · 글 {m}", confirmed_n: "확인됨 {n}", links_n: "바로가기 {n}",
    promise: "이 지식집의 약속", numbers: "한눈에 보기", numbers_by: "나누는 기준", table: "표로 보기", row: "세로", col: "가로", all: "전체", no_col: "(없음)", empty: "비어 있음", axis: "축 {n}",
    pick_cell: "칸을 누르면 그 안의 글이 나옵니다.", in_cell: "고른 칸", items: "요소", links: "바로가기", link_home: "글이 있는 곳: {n}",
    confirmed: "확인됨", not_confirmed: "확인 안 됨", how: "확인한 방법: {n} ({m})", by: "{n} · {m}", history: "고치기 전 글 보기", history_none: "고친 적이 없습니다.", history_rev: "{n}번째 글", also: "다른 칸에서도 보임",
    near: "옆 칸으로 가기", near_hint: "한 가지만 다른 곳입니다.", more: "외 {n}", results: "'{n}' 찾은 글 {m}개", no_results: "맞는 글이 없습니다. 다른 낱말로 찾아보세요.", broken: "읽지 못하거나 겹친 파일이 {n}개 있습니다(데이터 폴더의 wiki).", back: "뒤로",
  },
  en: {
    tab_log: "Messages", tab_wiki: "Wiki", home: "Knowledge bases", search: "Find by symptom or words", search_button: "Find", loading: "Loading…", failed: "Could not load", no_reply: "No usable answer from the hub. Refresh to try again.", gone: "That entry was deleted in the meantime. Reload the page.", reload: "Reload",
    none: "No knowledge base yet. Try asking an AI to create a wiki subspace.", counts: "{n} element(s) · {m} entries", confirmed_n: "{n} confirmed", links_n: "{n} shortcut(s)",
    promise: "How this knowledge base is used", numbers: "At a glance", numbers_by: "Split by", table: "As a table", row: "Rows", col: "Columns", all: "All", no_col: "(none)", empty: "empty", axis: "axis {n}",
    pick_cell: "Select a cell to see what is in it.", in_cell: "Selected cell", items: "Elements", links: "Shortcuts", link_home: "kept in: {n}",
    confirmed: "Confirmed", not_confirmed: "Not confirmed", how: "How it was confirmed: {n} ({m})", by: "{n} · {m}", history: "Show earlier versions", history_none: "It has not been edited.", history_rev: "Version {n}", also: "Also shown in",
    near: "Go to a neighbor", near_hint: "Places that differ in one respect.", more: "+{n}", results: "{m} entries for '{n}'", no_results: "Nothing matches. Try other words.", broken: "{n} file(s) are unreadable or overlapping (wiki in the data folder).", back: "Back",
  },
});
