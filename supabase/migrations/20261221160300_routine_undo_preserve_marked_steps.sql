begin;

-- Preserve the time of a sibling the person has already marked. Legacy reverts
-- still belong in the receipt even if the person has since marked the step.
do $$
declare
  definition text := pg_get_functiondef(
    'public.revert_routine_occurrence_move(uuid,timestamptz,text,uuid,text)'::regprocedure);
  marker text := $old$        if undo_id is null then
          member_key :=$old$;
  replacement text := $new$        if undo_id is null then
          if member_id <> anchor.id and occ.status <> 'unresolved' then
            continue;
          end if;
          member_key :=$new$;
begin
  if cardinality(string_to_array(definition, marker)) <> 2 then
    raise exception 'Expected one routine Undo eligibility check';
  end if;
  execute replace(definition, marker, replacement);
end $$;

commit;
