-- Tỉ lệ trả thưởng thông thường của PLAYER đổi từ 1:1 sang 0.95:1 (bằng
-- BANKER). Người thắng cửa Player nhận lại gốc + 95% tiền cược (làm tròn
-- xuống), y như cửa Banker. Chế độ odds205 (1.1:1) và các cửa khác giữ
-- nguyên. Hàm được tạo lại nguyên văn từ baseline, chỉ đổi đúng 1 dòng.

CREATE OR REPLACE FUNCTION public.resolve_tiger_baccarat_round(p_round_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_user_id text := auth.uid()::text;
  v_round record;
  v_game_slug text;
  v_cfg record;
  v_forced text;
  v_odds205 boolean;
  v_phand jsonb;
  v_bhand jsonb;
  v_pscore int;
  v_bscore int;
  v_p3 jsonb;
  v_p3val int;
  v_bdraws boolean;
  v_coin double precision;
  v_bet_player bigint;
  v_bet_banker bigint;
  v_bet_tie bigint;
  v_bet_tiger bigint;
  v_bet_pp bigint;
  v_bet_bp bigint;
  v_winners text[] := array[]::text[];
  v_summary text[] := array[]::text[];
  v_payout bigint := 0;
  v_pay bigint;
  v_new_balance bigint;
  v_new_version bigint;
begin
  if v_user_id is null then
    raise exception 'not authenticated';
  end if;

  select * into v_round from public.casino_rounds
    where id = p_round_id and user_id = v_user_id and status = 'pending'
      and game_slug in ('tiger-baccarat', 'baccarat-long-ho')
    for update;
  if not found then
    raise exception 'round not found or already settled';
  end if;

  v_game_slug := v_round.game_slug;
  v_bet_player := coalesce((v_round.bets->>'player')::bigint, 0);
  v_bet_banker := coalesce((v_round.bets->>'banker')::bigint, 0);
  v_bet_tie := coalesce((v_round.bets->>'tie')::bigint, 0);
  v_bet_tiger := coalesce((v_round.bets->>'tiger')::bigint, 0);
  v_bet_pp := coalesce((v_round.bets->>'player_pair')::bigint, 0);
  v_bet_bp := coalesce((v_round.bets->>'banker_pair')::bigint, 0);

  select * into v_cfg from public.casino_secure_config where game_slug = v_game_slug for update;
  v_forced := coalesce(v_cfg.forced_outcome, 'auto');
  v_odds205 := coalesce(v_cfg.odds205, false);
  if v_forced <> 'auto' then
    update public.casino_secure_config set forced_outcome = 'auto', updated_at = now()
      where game_slug = v_game_slug;
  end if;

  v_phand := jsonb_build_array(public._tb_deal_card(), public._tb_deal_card());
  v_bhand := jsonb_build_array(public._tb_deal_card(), public._tb_deal_card());
  v_pscore := public._tb_score(v_phand);
  v_bscore := public._tb_score(v_bhand);

  if v_pscore < 8 and v_bscore < 8 then
    if v_pscore <= 5 then
      v_p3 := public._tb_deal_card();
      v_phand := v_phand || jsonb_build_array(v_p3);
      v_pscore := public._tb_score(v_phand);
    end if;

    if v_p3 is null then
      if v_bscore <= 5 then
        v_bhand := v_bhand || jsonb_build_array(public._tb_deal_card());
        v_bscore := public._tb_score(v_bhand);
      end if;
    else
      v_p3val := (v_p3->>'value')::int;
      v_bdraws := false;
      if v_bscore <= 2 then v_bdraws := true;
      elsif v_bscore = 3 and v_p3val <> 8 then v_bdraws := true;
      elsif v_bscore = 4 and v_p3val in (2,3,4,5,6,7) then v_bdraws := true;
      elsif v_bscore = 5 and v_p3val in (4,5,6,7) then v_bdraws := true;
      elsif v_bscore = 6 and v_p3val in (6,7) then v_bdraws := true;
      end if;
      if v_bdraws then
        v_bhand := v_bhand || jsonb_build_array(public._tb_deal_card());
        v_bscore := public._tb_score(v_bhand);
      end if;
    end if;
  end if;

  if v_forced = 'player' then
    v_phand := '[{"rank":"9","suit":"♥","is_red":true,"value":9},{"rank":"K","suit":"♠","is_red":false,"value":0}]'::jsonb;
    v_bhand := '[{"rank":"5","suit":"♦","is_red":true,"value":5},{"rank":"J","suit":"♣","is_red":false,"value":0}]'::jsonb;
  elsif v_forced = 'banker' then
    v_phand := '[{"rank":"4","suit":"♠","is_red":false,"value":4},{"rank":"Q","suit":"♥","is_red":true,"value":0}]'::jsonb;
    v_bhand := '[{"rank":"9","suit":"♦","is_red":true,"value":9},{"rank":"K","suit":"♣","is_red":false,"value":0}]'::jsonb;
  elsif v_forced = 'tie' then
    v_phand := '[{"rank":"8","suit":"♥","is_red":true,"value":8},{"rank":"10","suit":"♠","is_red":false,"value":0}]'::jsonb;
    v_bhand := '[{"rank":"8","suit":"♦","is_red":true,"value":8},{"rank":"J","suit":"♣","is_red":false,"value":0}]'::jsonb;
  elsif v_forced = 'tiger' then
    v_phand := '[{"rank":"5","suit":"♥","is_red":true,"value":5},{"rank":"10","suit":"♠","is_red":false,"value":0}]'::jsonb;
    v_bhand := '[{"rank":"6","suit":"♦","is_red":true,"value":6},{"rank":"Q","suit":"♣","is_red":false,"value":0}]'::jsonb;
  end if;
  v_pscore := public._tb_score(v_phand);
  v_bscore := public._tb_score(v_bhand);

  if v_odds205 then
    if v_pscore = v_bscore or v_forced in ('auto','tie') then
      v_coin := random();
      if v_coin >= 0.5 then
        v_phand := '[{"rank":"9","suit":"♥","is_red":true,"value":9},{"rank":"K","suit":"♠","is_red":false,"value":0}]'::jsonb;
        v_bhand := '[{"rank":"5","suit":"♦","is_red":true,"value":5},{"rank":"J","suit":"♣","is_red":false,"value":0}]'::jsonb;
      else
        v_phand := '[{"rank":"4","suit":"♠","is_red":false,"value":4},{"rank":"Q","suit":"♥","is_red":true,"value":0}]'::jsonb;
        v_bhand := '[{"rank":"9","suit":"♦","is_red":true,"value":9},{"rank":"K","suit":"♣","is_red":false,"value":0}]'::jsonb;
      end if;
    elsif v_pscore = v_bscore then
      v_phand := '[{"rank":"8","suit":"♠","is_red":false,"value":8},{"rank":"K","suit":"♥","is_red":true,"value":0}]'::jsonb;
      v_bhand := '[{"rank":"3","suit":"♦","is_red":true,"value":3},{"rank":"4","suit":"♣","is_red":false,"value":4}]'::jsonb;
    end if;
    v_pscore := public._tb_score(v_phand);
    v_bscore := public._tb_score(v_bhand);
  end if;

  if jsonb_array_length(v_phand) = 2 and (v_phand->0->>'rank') = (v_phand->1->>'rank') then
    v_winners := array_append(v_winners, 'player_pair');
    if v_bet_pp > 0 then
      v_pay := v_bet_pp * 11 + v_bet_pp;
      v_payout := v_payout + v_pay;
      v_summary := array_append(v_summary, 'PLAYER PAIR (11:1): +' || v_pay);
    end if;
  end if;
  if jsonb_array_length(v_bhand) = 2 and (v_bhand->0->>'rank') = (v_bhand->1->>'rank') then
    v_winners := array_append(v_winners, 'banker_pair');
    if v_bet_bp > 0 then
      v_pay := v_bet_bp * 11 + v_bet_bp;
      v_payout := v_payout + v_pay;
      v_summary := array_append(v_summary, 'BANKER PAIR (11:1): +' || v_pay);
    end if;
  end if;

  if v_pscore > v_bscore then
    v_winners := array_append(v_winners, 'player');
    if v_bet_player > 0 then
      v_pay := case when v_odds205 then floor(v_bet_player * 2.1) else floor(v_bet_player * 0.95) + v_bet_player end;
      v_payout := v_payout + v_pay;
      v_summary := array_append(v_summary, 'PLAYER thắng: +' || v_pay);
    end if;
  elsif v_bscore > v_pscore then
    v_winners := array_append(v_winners, 'banker');
    if v_bet_banker > 0 then
      v_pay := case when v_odds205 then floor(v_bet_banker * 2.1) else floor(v_bet_banker * 0.95) + v_bet_banker end;
      v_payout := v_payout + v_pay;
      v_summary := array_append(v_summary, 'BANKER thắng: +' || v_pay);
    end if;
    if v_bscore = 6 then
      v_winners := array_append(v_winners, 'tiger');
      if v_bet_tiger > 0 then
        v_pay := v_bet_tiger * 40 + v_bet_tiger;
        v_payout := v_payout + v_pay;
        v_summary := array_append(v_summary, 'TIGER 6 ĐIỂM (40:1): +' || v_pay);
      end if;
    end if;
  else
    v_winners := array_append(v_winners, 'tie');
    if v_bet_tie > 0 then
      v_pay := v_bet_tie * 8 + v_bet_tie;
      v_payout := v_payout + v_pay;
      v_summary := array_append(v_summary, 'TIE Hòa (8:1): +' || v_pay);
    else
      v_payout := v_payout + v_bet_player + v_bet_banker;
    end if;
  end if;

  if v_payout > 0 then
    perform set_config('app.trusted_balance_rpc', 'on', true);
    update public.users
      set balance = greatest(0, balance + v_payout),
          balance_version = balance_version + 1,
          last_active = now()
      where id = v_user_id
      returning balance, balance_version into v_new_balance, v_new_version;
  else
    select balance, balance_version into v_new_balance, v_new_version
      from public.users where id = v_user_id;
  end if;

  update public.casino_rounds
    set status = 'settled', updated_at = now(),
        round_state = jsonb_build_object('player_hand', v_phand, 'banker_hand', v_bhand, 'payout', v_payout)
    where id = p_round_id;

  return jsonb_build_object(
    'player_hand', v_phand,
    'banker_hand', v_bhand,
    'player_score', v_pscore,
    'banker_score', v_bscore,
    'winning_zones', to_jsonb(v_winners),
    'win_summary', to_jsonb(v_summary),
    'total_payout', v_payout,
    'balance', v_new_balance,
    'balance_version', v_new_version
  );
end;
$function$;

REVOKE EXECUTE ON FUNCTION public.resolve_tiger_baccarat_round(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_tiger_baccarat_round(uuid) TO authenticated, service_role;
