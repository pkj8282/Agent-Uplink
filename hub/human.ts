// 이 PC의 사람(채팅 2단계~). 계정이 아니므로 계정 저장소(getOrCreate·setDm)에 넣지 않는다 — 넣으면 유령 계정이 생긴다.

/** 사람 글의 보낸 이이자 사용자 DM의 상대 자리(채팅 DM 1단계). 계정 id 형식(UUID 등)과 겹치지 않는다. 사람 표시는 Message.human으로만 판단한다. */
export const HUMAN_ID = "@user";

export const isHumanId = (id: string): boolean => id === HUMAN_ID;
