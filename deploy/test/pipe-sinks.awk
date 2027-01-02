# パイプの右側に居て、入力を最後まで読まずに終わりうるコマンドを列挙する（pipefail-sigpipe.test.sh が呼ぶ）。
#   LC_ALL=C awk -f pipe-sinks.awk <file>   → 1 件 1 行「行番号<TAB>その行の本文」
# 読み終えた時点で引用符や括弧が閉じていなければ「0<TAB>…」を出す。読み違えたまま「0 件」と言わないため。
#
# 1 文字ずつ読み、いま何の中に居るかを積む:
#   C コマンドの並び（`$( )` `<( )` `( )` バッククォートの中も同じ）  D "…"  H heredoc の本文
#   P ${…}  A (( … ))
# 引用符の中の `$( )` も C なので、どこに書かれたパイプも同じ規則で見える。

# ワークフロー（*.yml）は `run:` の中身だけをコマンドとして読む。行番号は元のまま。
FILENAME ~ /\.ya?ml$/ { text[NR] = $0; code = run_line($0); src = src code "\n"; next }   # run_line が src の末尾を直すので、先に呼ぶ
{ text[NR] = $0; src = src $0 "\n" }

function run_line(s,   ind) {
  match(s, /^ */); ind = RLENGTH
  if (in_run && (s ~ /^ *$/ || ind > run_key)) {
    if (s ~ /^ *$/) return ""
    if (run_ind < 0) run_ind = ind
    else if (folded) src = substr(src, 1, length(src) - 1) " \\\n"   # 前の行とつなぐ
    return substr(s, run_ind + 1)
  }
  in_run = 0
  if (!match(s, /^ *(- +)?run: */)) { if (s ~ /^ *(- +)?run:/) unreadable = NR; return "" }
  run_key = index(s, "run:") - 1; run_ind = -1
  s = substr(s, RLENGTH + 1)
  if (s ~ /^(["'#]|$)/) { unreadable = NR; return "" }
  in_run = 1; folded = (s !~ /^\|/)
  if (s ~ /^[|>][-+0-9]*[ \t]*(#.*)?$/) return ""
  run_ind = run_key + 1
  return s
}

function push(t, closer) { d++; type[d] = t; close_by[d] = closer; body_end[d] = 0; paren[d] = 0; cases[d] = ""; if (t == "C") new_command(0) }
function new_command(from_pipe) { nw[d] = 0; word[d] = ""; in_word[d] = 0; quoted[d] = 0; piped[d] = from_pipe; in_test[d] = 0 }
function add(s) { if (type[d] == "C") { word[d] = word[d] s; in_word[d] = 1 } }
function case_state() { return substr(cases[d], length(cases[d])) }
function set_case(s) { cases[d] = substr(cases[d], 1, length(cases[d]) - 1) s }

function end_word(   w, q) {
  if (!in_word[d]) return
  w = word[d]; q = quoted[d]; word[d] = ""; in_word[d] = 0; quoted[d] = 0
  if (case_state() == "P") {
    if (w == "esac" && !q) { set_case(""); new_command(0); nw[d] = 1; words[d, 1] = w }
    return
  }
  if (nw[d] == 0 && !q) {
    if (w ~ /^(if|!|\{|time)$/) { new_command(piped[d]); return }   # `| { head -1; }` の head もパイプを読む
    if (w ~ /^(then|elif|else|while|until|do)$/) { new_command(0); return }
    if (w == "esac" && case_state() == "B") set_case("")
    if (w == "[[") in_test[d] = 1
  }
  if (w == "]]") in_test[d] = 0
  words[d, ++nw[d]] = w
  if (nw[d] == 1) line_of[d] = line
  if (nw[d] == 3 && w == "in" && words[d, 1] == "case") { cases[d] = cases[d] "P"; new_command(0) }
}
function end_command(next_piped) {
  end_word()
  if (piped[d] && nw[d] == 0 && next_piped == 0 && at_newline) return   # `|` の直後の改行
  if (piped[d] && stops_early()) printf "%d\t%s\n", line_of[d], text[line_of[d]]
  new_command(next_piped)
}

# いまのコマンドが、標準入力を最後まで読まずに終わりうるか
function stops_early(   k, n, name) {
  n = nw[d]
  for (k = 1; k <= n && words[d, k] ~ /^([A-Za-z_][A-Za-z0-9_]*=.*|command|builtin|exec|env|sudo|nice|timeout|stdbuf|-.*|[0-9.]+[smhd]?)$/; k++);
  if (k > n) return 0
  name = words[d, k]; sub(/^.*\//, "", name)
  if (name == "read") return 1
  if (name == "head") return head_stops(k + 1, n)
  if (name ~ /^[ef]?grep$/) return grep_stops(k + 1, n)
  if (name ~ /^[gm]?awk$/) return awk_stops(k + 1, n)
  if (name == "sed") return sed_stops(k + 1, n)
  return 0
}
# 負の数（最後の N 行を除く）だけは最後まで読む
function head_stops(k, n,   w) {
  for (; k <= n; k++) {
    w = words[d, k]
    if (w ~ /^(-[a-z]*[nc]|--(lines|bytes)=)-[0-9]/) return 0
    if (w ~ /^(-[a-z]*[nc]|--lines|--bytes)$/ && words[d, k + 1] ~ /^-[0-9]/) return 0
  }
  return 1
}
function grep_stops(k, n,   w, j, c) {
  for (; k <= n; k++) {
    w = words[d, k]
    if (w == "--") return 0
    if (w ~ /^--(quiet|silent|files-with-matches|files-without-match|max-count(=.*)?)$/) return 1
    if (w ~ /^--(regexp|file)$/) { k++; continue }
    if (w !~ /^-[A-Za-z0-9]/) continue
    for (j = 2; j <= length(w); j++) {
      c = substr(w, j, 1)
      if (c ~ /[qlLm]/) return 1
      if (c ~ /[efABCdD]/) { if (j == length(w)) k++; break }   # 残り（無ければ次の語）は値
    }
  }
  return 0
}
# END の中の exit は読み終えた後なので数えない
function awk_stops(k, n,   w) {
  for (; k <= n; k++) {
    w = words[d, k]
    gsub(/"[^"]*"/, "", w); gsub(/\/[^\/\n]*\//, "", w); gsub(/#[^\n]*/, "", w)   # 文字列・正規表現・コメントの順に除く
    sub(/(^|[^A-Za-z0-9_])END[ \t\n]*\{.*$/, "", w)
    if (w ~ /(^|[^A-Za-z0-9_])exit([^A-Za-z0-9_]|$)/) return 1
  }
  return 0
}
# 見るのは sed のプログラムだけ（-e の次の語、-e が無ければ最初の語）。ファイル名の q は数えない
function sed_stops(k, n,   e, is_program) {
  for (; k <= n; k++) {
    if (words[d, k] ~ /^(-[A-Za-z]*e|--expression)$/) { e = 1; is_program = 1; continue }
    if (words[d, k] ~ /^-[A-Za-z]*f$/) { e = 1; k++; continue }
    if (words[d, k] ~ /^-/) continue
    if (!is_program && e) continue
    if (words[d, k] ~ /(^|[;{}\n0-9$\/!])[ \t]*[qQ][ \t]*[0-9]*[ \t]*([;}\n]|$)/) return 1
    e = 1; is_program = 0
  }
  return 0
}

# `<<` の直後から区切りの語を読み、本文の番が来るまで覚えておく
function heredoc_word(   c, w, q, strip) {
  strip = (substr(src, i, 1) == "-"); if (strip) i++
  while (substr(src, i, 1) ~ /[ \t]/) i++
  for (w = ""; (c = substr(src, i, 1)) !~ /[ \t\n;|&<>()]/; i++) {
    if (c == "\\" || c == "'" || c == "\"") q = 1
    else w = w c
  }
  hd_word[++nhd] = w; hd_quoted[nhd] = q; hd_strip[nhd] = strip
}
# 行末まで来たら、待っている heredoc の本文を 1 つ開く。区切りが引用されていれば中身は展開されないので飛ばすが、
# `set -o pipefail` を含む本文は別の場所で走るスクリプトなので、コマンドとして読む（verify-site.sh が ssh に流す形）
function open_heredoc(   h, p, e, l, script) {
  h = ++hd_done
  for (p = i; p <= len; p = e + 1) {
    e = index(substr(src, p, 65536), "\n"); e = e ? p + e - 1 : len
    l = substr(src, p, e - p); if (hd_strip[h]) sub(/^\t+/, "", l)
    if (l == hd_word[h]) break
    if (l ~ /^[ \t]*set -.*pipefail/) script = 1
  }
  if (hd_quoted[h] && !script) { skip_to(p); skip_line = 1; return }
  push(hd_quoted[h] ? "C" : "H", ""); body_end[d] = p
}
function skip_to(p) { for (; i < p; i++) if (substr(src, i, 1) == "\n") line++ }

# `$…` と バッククォートは、どの文脈でも同じ読み方をする。読んだら 1
function expansion(c, c2) {
  if (c == "`") { add("\002"); push("C", "`"); i++; return 1 }
  if (c != "$") return 0
  if (c2 == "(" && substr(src, i + 2, 1) == "(") { add("\002"); push("A", ""); i += 3; return 1 }
  if (c2 == "(") { add("\002"); push("C", ")"); i += 2; return 1 }
  if (c2 == "{") {
    add("\002"); i += 2
    # "${x:-it's}" の ' は文字、"${x#'a'}" の ' は引用符
    match(substr(src, i, 200), /^[#!]?([A-Za-z0-9_]+|[@*#?$!-])(\[[^]]*\])?/)
    c = (type[d] ~ /[DHP]/ && substr(src, i + RLENGTH, 1) !~ /[#%\/^,]/)
    push("P", ""); literal_sq[d] = c
    return 1
  }
  return 0
}
function single_quoted(   e, s) {
  e = index(substr(src, i + 1), "'"); if (!e) e = len - i
  s = substr(src, i + 1, e - 1); add(s); quoted[d] = 1; skip_to(i + e + 1)
}
function ansi_quoted() {
  quoted[d] = 1; add("")
  for (i += 2; i <= len && substr(src, i, 1) != "'"; i++) { if (substr(src, i, 1) == "\\") i++; if (substr(src, i, 1) == "\n") line++ }
  i++
}

function in_command(c, c2,   cs) {
  if (c ~ /[ \t\n;|&)]/ && word[d] ~ /^(esac|\]\])$/) end_word()   # `;; esac)` と `]];` は、次の記号を読む前に文脈を閉じる
  cs = case_state()
  if (c == "'") { single_quoted(); return }
  if (c == "$" && c2 == "'") { ansi_quoted(); return }
  if (c == "\"") { quoted[d] = 1; add(""); push("D", ""); i++; return }
  if (c == close_by[d] && !(c == ")" && cs == "P")) { at_newline = 0; end_command(0); d--; i++; return }
  if (expansion(c, c2)) return
  if (c ~ /[ \t]/) { end_word(); i++; return }
  if (c == "#" && !in_word[d]) { while ((c = substr(src, i, 1)) != "\n" && !(c == "`" && close_by[d] == "`")) i++; return }
  if (c == "\n") { at_newline = 1; if (cs == "P" || in_test[d]) end_word(); else end_command(0); line++; i++; if (hd_done < nhd) open_heredoc(); return }
  if (c ~ /[<>]/ && c2 == "(") { add("\002"); push("C", ")"); i += 2; return }
  if (cs == "P") {
    if (c == ")") { end_word(); set_case("B"); new_command(0) } else if (c == "|") end_word(); else if (c != "(") add(c)
    i++; return
  }
  if (in_test[d]) { add(c); i++; return }
  if (c == "<" && c2 == "<") {
    end_word()
    if (substr(src, i + 2, 1) == "<") { i += 3; return }
    i += 2; heredoc_word(); return
  }
  if (c ~ /[<>]/ || (c == "&" && c2 == ">")) { end_word(); i++; if (substr(src, i, 1) ~ /[>&|]/) i++; return }
  if (c == "(") {
    if (c2 == "(" && !in_word[d] && (nw[d] == 0 || words[d, 1] == "for")) { push("A", ""); i += 2; return }
    c = piped[d] && nw[d] == 0 && !in_word[d]
    add(""); push("C", ")"); piped[d] = c; i++; return
  }
  at_newline = 0
  if (c == "|") { if (c2 == "|") { end_command(0); i += 2 } else { end_command(1); i += (c2 == "&") ? 2 : 1 } return }
  if (c == "&") { end_command(0); i += (c2 == "&") ? 2 : 1; return }
  if (c == ";") {
    end_command(0); i++
    if (c2 ~ /[;&]/) { i++; if (substr(src, i, 1) == "&") i++; if (cs == "B") set_case("P") }
    return
  }
  add(c); i++
}

END {
  len = length(src); i = 1; line = 1; d = 0; push("C", "")
  while (i <= len) {
    if (skip_line) { while (substr(src, i, 1) != "\n" && i <= len) i++; skip_line = 0; i++; line++; if (hd_done < nhd) open_heredoc(); continue }
    t = type[d]
    if (body_end[d] && i >= body_end[d]) { if (t == "C") { at_newline = 0; end_command(0) } d--; skip_line = 1; continue }
    c = substr(src, i, 1); c2 = substr(src, i + 1, 1)
    if (c == "\\") { if (c2 == "\n") line++; else add(c2); i += 2; continue }
    if (t == "C") { in_command(c, c2); continue }
    if (expansion(c, c2)) continue
    if (c == "\n") line++
    if (t == "D") { if (c == "\"") d--; else if (type[d - 1] == "C") word[d - 1] = word[d - 1] c }
    else if (t == "P") {
      if (c == "}") d--
      else if (c == "\"") { push("D", ""); }
      else if (c == "'" && !literal_sq[d]) { single_quoted(); continue }
    }
    else if (t == "A") {
      if (c == "\"") push("D", "")
      else if (c == "(") paren[d]++
      else if (c == ")") { if (paren[d] > 0) paren[d]--; else { d--; i++ } }
    }
    i++
  }
  at_newline = 0
  if (d == 1) end_command(0)
  if (unreadable) printf "0\t（%d 行目の run: は読めない書き方。`run: |` で書く）\n", unreadable
  if (d != 1 || cases[1] != "") printf "0\t（読み終えたのに %s が閉じていない。走査が構文を読み違えている）\n", type[d]
}
