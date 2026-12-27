-- Run on OpenWrt with PassWall2. Simulate the download and filesystem in memory.
local api = require "luci.passwall2.api"
local base = "vless://00000000-0000-0000-0000-000000000001@example.org:443?security=reality&type=tcp#"
local name = "🇷🇺 Россия"
local files = {
	["/tmp/doxfie-job/subscribe.json"] = api.jsonc.stringify({action="preview", url="https://sub.doxfie.top/test"}),
	["/etc/doxfie-hwid"] = ("a"):rep(64)
}
package.loaded["nixio.fs"] = {
	readfile = function(path) return files[path] end,
	writefile = function(path, value) files[path] = value; return true end,
	access = function() return true end,
	unlink = function() end
}
io.open = function() return {write=function() end, close=function() return true end} end
api.sys.call = function() return 0 end
for _, suffix in ipairs({" [для поездок за границу]", " [для поездок]"}) do
	files["/tmp/doxfie-job/subscription"] = table.concat({
		base .. api.UrlEncode(name .. suffix), base .. name,
		base .. "🇪🇺 Автовыбор", base .. "🇷🇺 БС LTE", base .. "🇷🇺 Россия [тест]",
		base .. "🇦🇹 Австрия [RU-bridge]"
	}, "\n")
	dofile("/usr/libexec/doxfie-subscribe")
	local nodes = api.jsonc.parse(files["/tmp/doxfie-sub-preview/info"]).nodes
	assert(#nodes == 2 and nodes[1] == name and nodes[2] == "🇦🇹 Австрия [RU-bridge]")
	assert(files["/tmp/doxfie-sub-preview/body"] == base .. api.UrlEncode(name) .. "\n" .. base .. nodes[2] .. "\n")
end

local function marked(param, label)
	return base:sub(1, -2) .. "&" .. param .. "#" .. api.UrlEncode(label)
end
files["/tmp/doxfie-job/subscription"] = table.concat({
	marked("excludeFromAutoSelect=true", name .. " [для поездок за границу]"),
	marked("excludeFromAutoSelect=false", name),
	marked("excludeFromAutoSelect=%74rue&type=tcp", "🇵🇱 Польша"),
	marked("excludeFromAutoSelect=false", "🇦🇹 Австрия"),
	marked("path=excludeFromAutoSelect=true", "🇦🇹 Австрия [RU-bridge]")
}, "\n")
dofile("/usr/libexec/doxfie-subscribe")
local flags = api.jsonc.parse(files["/tmp/doxfie-sub-preview/info"]).autoExclusions
assert(flags[name] == true and flags["🇵🇱 Польша"] == true)
assert(flags["🇦🇹 Австрия"] == false and flags["🇦🇹 Австрия [RU-bridge]"] == nil)
