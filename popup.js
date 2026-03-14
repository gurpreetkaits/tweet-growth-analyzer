const statusEl = document.getElementById("status");
const analyzeBtn = document.getElementById("analyzeBtn");
const stopBtn = document.getElementById("stopBtn");
const progressBar = document.getElementById("progressBar");
const progressFill = document.getElementById("progressFill");

function setStatus(msg, type = "") {
  statusEl.textContent = msg;
  statusEl.className = "status" + (type ? ` ${type}` : "");
}

function setProgress(pct) {
  progressBar.classList.add("active");
  progressFill.style.width = `${pct}%`;
}

analyzeBtn.addEventListener("click", async () => {
  const minFollowers = parseInt(document.getElementById("minFollowers").value) || 5000;
  const minViews = parseInt(document.getElementById("minViews").value) || 1000;
  const scrollRounds = parseInt(document.getElementById("scrollRounds").value) || 30;

  analyzeBtn.disabled = true;
  stopBtn.style.display = "block";
  setStatus("Connecting to page...");
  setProgress(0);

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    if (!tab.url || (!tab.url.includes("x.com/") && !tab.url.includes("twitter.com/"))) {
      setStatus("Please navigate to an X/Twitter profile page first.", "error");
      analyzeBtn.disabled = false;
      stopBtn.style.display = "none";
      return;
    }

    // Inject and run
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: runAnalysis,
      args: [minFollowers, minViews, scrollRounds],
    });

    const data = results[0]?.result;
    if (!data) {
      setStatus("No data returned. Make sure you're on a profile page.", "error");
    } else if (data.error) {
      setStatus(data.error, "error");
    } else {
      setStatus("Analysis complete! Opening report...", "success");
      // Send report to content script to render
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: showReport,
        args: [data],
      });
    }
  } catch (err) {
    setStatus(`Error: ${err.message}`, "error");
  }

  analyzeBtn.disabled = false;
  stopBtn.style.display = "none";
  progressBar.classList.remove("active");
});

stopBtn.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => { window.__TGA_STOP = true; },
  });
  setStatus("Stopping...");
});

// ── This function runs IN the page context ──
function runAnalysis(minFollowers, minViews, scrollRounds) {
  return new Promise(async (resolve) => {
    window.__TGA_STOP = false;

    // --- Helpers ---
    function parseCount(text) {
      if (!text) return 0;
      text = text.replace(/,/g, "").trim();
      const m = text.match(/([\d.]+)\s*([KkMm]?)/);
      if (!m) return 0;
      let n = parseFloat(m[1]);
      const suffix = m[2].toUpperCase();
      if (suffix === "K") n *= 1000;
      if (suffix === "M") n *= 1000000;
      return Math.round(n);
    }

    function sleep(ms) {
      return new Promise((r) => setTimeout(r, ms));
    }

    // --- Check if on profile page ---
    const path = window.location.pathname;
    const pathParts = path.split("/").filter(Boolean);
    if (pathParts.length === 0 || pathParts[0] === "home" || pathParts[0] === "search" || pathParts[0] === "explore" || pathParts[0] === "notifications" || pathParts[0] === "messages" || pathParts[0] === "i") {
      resolve({ error: "Please navigate to a user's profile page (e.g. x.com/username)" });
      return;
    }

    const username = pathParts[0];

    // --- Get follower count ---
    await sleep(1000);
    let followerCount = 0;
    const followerLinks = document.querySelectorAll(`a[href="/${username}/verified_followers"], a[href="/${username}/followers"]`);
    for (const link of followerLinks) {
      const text = link.textContent;
      followerCount = parseCount(text);
      if (followerCount > 0) break;
    }

    if (followerCount < minFollowers) {
      resolve({
        error: `This account has ~${followerCount.toLocaleString()} followers (minimum: ${minFollowers.toLocaleString()}). Not enough for growth analysis.`,
      });
      return;
    }

    // --- Get profile info ---
    let displayName = "";
    let bio = "";
    try {
      const nameEl = document.querySelector('[data-testid="UserName"]');
      if (nameEl) {
        const spans = nameEl.querySelectorAll("span");
        if (spans.length > 0) displayName = spans[0].textContent;
      }
      const bioEl = document.querySelector('[data-testid="UserDescription"]');
      if (bioEl) bio = bioEl.textContent;
    } catch (e) {}

    // --- Scroll and collect tweets ---
    const tweets = new Map(); // dedupe by text hash
    let scrollCount = 0;

    // First scroll to top
    window.scrollTo(0, 0);
    await sleep(500);

    // Click on "Posts" tab if available
    const tabList = document.querySelector('[role="tablist"]');
    if (tabList) {
      const tabs = tabList.querySelectorAll('[role="tab"]');
      for (const tab of tabs) {
        if (tab.textContent.trim() === "Posts") {
          tab.click();
          await sleep(1000);
          break;
        }
      }
    }

    function scrapeTweetsOnScreen() {
      const articles = document.querySelectorAll('article[data-testid="tweet"]');
      for (const article of articles) {
        try {
          // Skip retweets
          const socialContext = article.querySelector('[data-testid="socialContext"]');
          if (socialContext && socialContext.textContent.toLowerCase().includes("reposted")) continue;

          // Get tweet text
          const tweetTextEl = article.querySelector('[data-testid="tweetText"]');
          const tweetText = tweetTextEl ? tweetTextEl.textContent.trim() : "";
          if (!tweetText && !article.querySelector('[data-testid="tweetPhoto"]') && !article.querySelector('[data-testid="videoPlayer"]')) continue;

          const key = tweetText.slice(0, 100) || Math.random().toString();
          if (tweets.has(key)) continue;

          // Get metrics
          const replyBtn = article.querySelector('[data-testid="reply"]');
          const retweetBtn = article.querySelector('[data-testid="retweet"]');
          const likeBtn = article.querySelector('[data-testid="like"] span, [data-testid="unlike"] span');
          const viewsEl = article.querySelector('a[href*="/analytics"]');

          const replies = replyBtn ? parseCount(replyBtn.getAttribute("aria-label")?.match(/(\d[\d,.]*[KkMm]?)/)?.[1] || "0") : 0;
          const retweets = retweetBtn ? parseCount(retweetBtn.getAttribute("aria-label")?.match(/(\d[\d,.]*[KkMm]?)/)?.[1] || "0") : 0;

          let likes = 0;
          const likeContainer = article.querySelector('[data-testid="like"], [data-testid="unlike"]');
          if (likeContainer) {
            likes = parseCount(likeContainer.getAttribute("aria-label")?.match(/(\d[\d,.]*[KkMm]?)/)?.[1] || "0");
          }

          let views = 0;
          if (viewsEl) {
            views = parseCount(viewsEl.textContent);
          }

          // Get time
          const timeEl = article.querySelector("time");
          const datetime = timeEl ? timeEl.getAttribute("datetime") : null;

          // Check for media
          const hasImage = !!article.querySelector('[data-testid="tweetPhoto"]');
          const hasVideo = !!article.querySelector('[data-testid="videoPlayer"]');
          const hasLink = !!article.querySelector('[data-testid="card.wrapper"]');

          // Check if thread / long-form
          const isThread = tweetText.includes("🧵") || tweetText.toLowerCase().includes("thread") || tweetText.includes("1/");

          // Get quote tweet
          const hasQuote = !!article.querySelector('[data-testid="quoteTweet"]');

          tweets.set(key, {
            text: tweetText,
            replies,
            retweets,
            likes,
            views,
            datetime,
            hasImage,
            hasVideo,
            hasLink,
            hasQuote,
            isThread,
            engagement: replies + retweets + likes,
          });
        } catch (e) {}
      }
    }

    // Scroll loop
    for (let i = 0; i < scrollRounds; i++) {
      if (window.__TGA_STOP) break;

      scrapeTweetsOnScreen();
      window.scrollBy(0, window.innerHeight * 2);
      await sleep(1200 + Math.random() * 800);
      scrollCount++;

      // Check for "Retry" or end of timeline
      const retryBtn = document.querySelector('[role="button"]');
      if (retryBtn && retryBtn.textContent === "Retry") {
        retryBtn.click();
        await sleep(2000);
      }
    }

    // Final scrape
    scrapeTweetsOnScreen();

    const allTweets = Array.from(tweets.values());

    if (allTweets.length < 5) {
      resolve({ error: `Only found ${allTweets.length} tweets. Try scrolling manually first or increase scroll rounds.` });
      return;
    }

    // --- Check recent views threshold ---
    const recentTweets = allTweets
      .filter((t) => t.datetime)
      .sort((a, b) => new Date(b.datetime) - new Date(a.datetime))
      .slice(0, 10);

    const avgRecentViews = recentTweets.length > 0
      ? recentTweets.reduce((s, t) => s + t.views, 0) / recentTweets.length
      : 0;

    if (avgRecentViews < minViews && avgRecentViews > 0) {
      resolve({
        error: `Recent posts average ~${Math.round(avgRecentViews).toLocaleString()} views (minimum: ${minViews.toLocaleString()}). This account may not have strong recent growth.`,
      });
      return;
    }

    // --- ANALYSIS ENGINE ---
    function analyze(allTweets) {
      const sorted = [...allTweets].filter((t) => t.datetime).sort((a, b) => new Date(a.datetime) - new Date(b.datetime));
      const total = sorted.length;

      // 1. Top performing tweets
      const byEngagement = [...allTweets].sort((a, b) => b.engagement - a.engagement);
      const top10 = byEngagement.slice(0, 10);
      const bottom50 = byEngagement.slice(Math.floor(byEngagement.length / 2));

      // 2. Content type breakdown
      const contentTypes = {
        textOnly: allTweets.filter((t) => !t.hasImage && !t.hasVideo && !t.hasLink && !t.hasQuote).length,
        withImage: allTweets.filter((t) => t.hasImage).length,
        withVideo: allTweets.filter((t) => t.hasVideo).length,
        withLink: allTweets.filter((t) => t.hasLink).length,
        withQuote: allTweets.filter((t) => t.hasQuote).length,
        threads: allTweets.filter((t) => t.isThread).length,
      };

      // 3. Engagement by content type
      function avgEng(arr) {
        if (arr.length === 0) return 0;
        return Math.round(arr.reduce((s, t) => s + t.engagement, 0) / arr.length);
      }

      const engByType = {
        textOnly: avgEng(allTweets.filter((t) => !t.hasImage && !t.hasVideo && !t.hasLink && !t.hasQuote)),
        withImage: avgEng(allTweets.filter((t) => t.hasImage)),
        withVideo: avgEng(allTweets.filter((t) => t.hasVideo)),
        withLink: avgEng(allTweets.filter((t) => t.hasLink)),
        withQuote: avgEng(allTweets.filter((t) => t.hasQuote)),
        threads: avgEng(allTweets.filter((t) => t.isThread)),
      };

      // 4. Posting frequency over time
      const monthlyPosts = {};
      sorted.forEach((t) => {
        const d = new Date(t.datetime);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
        monthlyPosts[key] = (monthlyPosts[key] || 0) + 1;
      });

      // 5. Day of week analysis
      const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
      const dayEngagement = {};
      dayNames.forEach((d) => (dayEngagement[d] = { total: 0, count: 0 }));
      allTweets.forEach((t) => {
        if (t.datetime) {
          const day = dayNames[new Date(t.datetime).getDay()];
          dayEngagement[day].total += t.engagement;
          dayEngagement[day].count++;
        }
      });
      const bestDays = Object.entries(dayEngagement)
        .map(([day, d]) => ({ day, avg: d.count > 0 ? Math.round(d.total / d.count) : 0, count: d.count }))
        .sort((a, b) => b.avg - a.avg);

      // 6. Hour analysis
      const hourEngagement = {};
      for (let h = 0; h < 24; h++) hourEngagement[h] = { total: 0, count: 0 };
      allTweets.forEach((t) => {
        if (t.datetime) {
          const h = new Date(t.datetime).getHours();
          hourEngagement[h].total += t.engagement;
          hourEngagement[h].count++;
        }
      });
      const bestHours = Object.entries(hourEngagement)
        .map(([h, d]) => ({ hour: parseInt(h), avg: d.count > 0 ? Math.round(d.total / d.count) : 0, count: d.count }))
        .filter((h) => h.count >= 2)
        .sort((a, b) => b.avg - a.avg)
        .slice(0, 5);

      // 7. Tweet length analysis
      const shortTweets = allTweets.filter((t) => t.text.length <= 100);
      const medTweets = allTweets.filter((t) => t.text.length > 100 && t.text.length <= 280);
      const longTweets = allTweets.filter((t) => t.text.length > 280);

      const lengthAnalysis = {
        short: { count: shortTweets.length, avgEng: avgEng(shortTweets), label: "Short (≤100 chars)" },
        medium: { count: medTweets.length, avgEng: avgEng(medTweets), label: "Medium (100-280 chars)" },
        long: { count: longTweets.length, avgEng: avgEng(longTweets), label: "Long (280+ chars)" },
      };

      // 8. Topic / keyword extraction
      const wordFreq = {};
      const stopWords = new Set(["the", "a", "an", "is", "are", "was", "were", "be", "been", "being", "have", "has", "had", "do", "does", "did", "will", "would", "could", "should", "may", "might", "shall", "can", "need", "dare", "ought", "used", "to", "of", "in", "for", "on", "with", "at", "by", "from", "as", "into", "through", "during", "before", "after", "above", "below", "between", "out", "off", "over", "under", "again", "further", "then", "once", "here", "there", "when", "where", "why", "how", "all", "each", "every", "both", "few", "more", "most", "other", "some", "such", "no", "nor", "not", "only", "own", "same", "so", "than", "too", "very", "just", "because", "but", "and", "or", "if", "while", "that", "this", "it", "its", "i", "me", "my", "you", "your", "he", "his", "she", "her", "we", "our", "they", "their", "what", "which", "who", "whom", "these", "those", "am", "about", "up", "don't", "don", "t", "s", "re", "ve", "ll", "m", "d", "won", "isn", "aren", "wasn", "weren", "hasn", "haven", "hadn", "doesn", "didn", "couldn", "shouldn", "wouldn", "mustn", "let", "that's", "i'm", "it's", "get", "got", "like", "one", "also", "still", "even", "much", "going", "make", "really", "want", "think", "know", "see", "go", "come", "take", "give", "look", "find", "say", "tell", "back", "new", "now", "way", "well", "them", "us", "him", "her", "been"]);

      allTweets.forEach((t) => {
        const words = t.text.toLowerCase().replace(/https?:\/\/\S+/g, "").replace(/[^a-z0-9\s#@]/g, "").split(/\s+/);
        words.forEach((w) => {
          if (w.length > 2 && !stopWords.has(w)) {
            if (!wordFreq[w]) wordFreq[w] = { count: 0, totalEng: 0 };
            wordFreq[w].count++;
            wordFreq[w].totalEng += t.engagement;
          }
        });
      });

      const topKeywords = Object.entries(wordFreq)
        .filter(([, d]) => d.count >= 3)
        .map(([word, d]) => ({ word, count: d.count, avgEng: Math.round(d.totalEng / d.count) }))
        .sort((a, b) => b.avgEng - a.avgEng)
        .slice(0, 20);

      // 9. Hook analysis (first line patterns)
      const hookPatterns = {
        question: { pattern: /\?/, count: 0, totalEng: 0, label: "Asks a question" },
        number: { pattern: /^\d|^\s*\d/, count: 0, totalEng: 0, label: "Starts with number" },
        howTo: { pattern: /^how\s+(to|i)/i, count: 0, totalEng: 0, label: "How to / How I" },
        unpopular: { pattern: /unpopular|controversial|hot take/i, count: 0, totalEng: 0, label: "Unpopular/Hot take" },
        list: { pattern: /\d+\s*(things|ways|tips|reasons|steps|lessons|mistakes|habits|rules|secrets)/i, count: 0, totalEng: 0, label: "Listicle format" },
        personal: { pattern: /^i\s+(just|recently|spent|built|made|learned|quit|left|started)/i, count: 0, totalEng: 0, label: "Personal story" },
        imperative: { pattern: /^(stop|start|never|always|don't|do not|remember|forget|try)/i, count: 0, totalEng: 0, label: "Command/Imperative" },
        emoji: { pattern: /[\u{1F300}-\u{1F9FF}]/u, count: 0, totalEng: 0, label: "Uses emojis" },
        lineBreaks: { pattern: /\n/, count: 0, totalEng: 0, label: "Multi-line format" },
      };

      allTweets.forEach((t) => {
        const firstLine = t.text.split("\n")[0];
        for (const [, hp] of Object.entries(hookPatterns)) {
          if (hp.pattern.test(firstLine)) {
            hp.count++;
            hp.totalEng += t.engagement;
          }
        }
      });

      const hookAnalysis = Object.values(hookPatterns)
        .filter((h) => h.count >= 2)
        .map((h) => ({ label: h.label, count: h.count, avgEng: Math.round(h.totalEng / h.count) }))
        .sort((a, b) => b.avgEng - a.avgEng);

      // 10. Engagement trend (growth signal)
      const months = Object.keys(monthlyPosts).sort();
      const engagementTrend = months.map((m) => {
        const monthTweets = sorted.filter((t) => {
          const d = new Date(t.datetime);
          return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` === m;
        });
        return {
          month: m,
          posts: monthTweets.length,
          avgEng: avgEng(monthTweets),
          avgViews: monthTweets.length > 0 ? Math.round(monthTweets.reduce((s, t) => s + t.views, 0) / monthTweets.length) : 0,
        };
      });

      // 11. Viral tweets analysis (outliers)
      const avgEngAll = avgEng(allTweets);
      const viralTweets = allTweets.filter((t) => t.engagement > avgEngAll * 3).sort((a, b) => b.engagement - a.engagement);

      // 12. Reply ratio (how much they engage vs broadcast)
      const avgReplies = allTweets.length > 0 ? Math.round(allTweets.reduce((s, t) => s + t.replies, 0) / allTweets.length) : 0;
      const avgRetweets = allTweets.length > 0 ? Math.round(allTweets.reduce((s, t) => s + t.retweets, 0) / allTweets.length) : 0;
      const avgLikes = allTweets.length > 0 ? Math.round(allTweets.reduce((s, t) => s + t.likes, 0) / allTweets.length) : 0;

      // 13. Generate key insights
      const insights = [];

      // Best content type
      const bestType = Object.entries(engByType).sort((a, b) => b[1] - a[1])[0];
      if (bestType[1] > 0) {
        const typeLabels = { textOnly: "text-only posts", withImage: "image posts", withVideo: "video posts", withLink: "link posts", withQuote: "quote tweets", threads: "threads" };
        insights.push(`Their best performing format is **${typeLabels[bestType[0]]}** with ${bestType[1].toLocaleString()} avg engagement — ${Math.round((bestType[1] / avgEngAll) * 100 - 100)}% above their average.`);
      }

      // Best length
      const bestLength = Object.values(lengthAnalysis).sort((a, b) => b.avgEng - a.avgEng)[0];
      if (bestLength.count >= 3) {
        insights.push(`**${bestLength.label}** tweets perform best (${bestLength.avgEng.toLocaleString()} avg engagement).`);
      }

      // Best hook
      if (hookAnalysis.length > 0) {
        insights.push(`Top hook pattern: **"${hookAnalysis[0].label}"** — averages ${hookAnalysis[0].avgEng.toLocaleString()} engagement across ${hookAnalysis[0].count} posts.`);
      }

      // Posting frequency
      if (engagementTrend.length >= 2) {
        const recent = engagementTrend.slice(-3);
        const avgPostsRecent = Math.round(recent.reduce((s, m) => s + m.posts, 0) / recent.length);
        insights.push(`They post roughly **${avgPostsRecent} times/month** recently.`);
      }

      // Best days
      if (bestDays[0].avg > 0) {
        insights.push(`Best posting days: **${bestDays[0].day}** (${bestDays[0].avg.toLocaleString()} avg eng) and **${bestDays[1]?.day}** (${bestDays[1]?.avg.toLocaleString()} avg eng).`);
      }

      // Growth signal
      if (engagementTrend.length >= 4) {
        const firstHalf = engagementTrend.slice(0, Math.floor(engagementTrend.length / 2));
        const secondHalf = engagementTrend.slice(Math.floor(engagementTrend.length / 2));
        const firstAvg = firstHalf.reduce((s, m) => s + m.avgEng, 0) / firstHalf.length;
        const secondAvg = secondHalf.reduce((s, m) => s + m.avgEng, 0) / secondHalf.length;
        if (secondAvg > firstAvg) {
          const growthPct = Math.round(((secondAvg - firstAvg) / firstAvg) * 100);
          insights.push(`Engagement grew **${growthPct}%** from earlier to recent period — clear upward trajectory.`);
        }
      }

      // Viral content patterns
      if (viralTweets.length > 0) {
        const viralWithMedia = viralTweets.filter((t) => t.hasImage || t.hasVideo).length;
        const viralPct = Math.round((viralWithMedia / viralTweets.length) * 100);
        insights.push(`${viralTweets.length} viral posts (3x+ above avg). ${viralPct}% of viral posts included media.`);
      }

      return {
        username,
        displayName,
        bio,
        followerCount,
        totalTweetsAnalyzed: total,
        avgEngagement: avgEngAll,
        avgViews: Math.round(allTweets.reduce((s, t) => s + t.views, 0) / allTweets.length),
        avgReplies,
        avgRetweets,
        avgLikes,
        contentTypes,
        engByType,
        lengthAnalysis,
        hookAnalysis,
        bestDays,
        bestHours,
        topKeywords,
        engagementTrend,
        top10: top10.map((t) => ({
          text: t.text.slice(0, 200) + (t.text.length > 200 ? "..." : ""),
          likes: t.likes,
          retweets: t.retweets,
          views: t.views,
          engagement: t.engagement,
          hasImage: t.hasImage,
          hasVideo: t.hasVideo,
          datetime: t.datetime,
        })),
        viralCount: viralTweets.length,
        insights,
        monthlyPosts,
      };
    }

    resolve(analyze(allTweets));
  });
}

// ── This function renders the report overlay in the page ──
function showReport(data) {
  // Remove existing report
  const existing = document.getElementById("tga-report-overlay");
  if (existing) existing.remove();

  function fmt(n) {
    if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
    if (n >= 1000) return (n / 1000).toFixed(1) + "K";
    return n.toString();
  }

  function bar(value, max, color = "#1d9bf0") {
    const pct = max > 0 ? Math.min((value / max) * 100, 100) : 0;
    return `<div style="display:flex;align-items:center;gap:8px;margin:2px 0">
      <div style="flex:1;height:8px;background:#1a1a1a;border-radius:4px;overflow:hidden">
        <div style="width:${pct}%;height:100%;background:${color};border-radius:4px"></div>
      </div>
      <span style="font-size:12px;color:#999;min-width:50px;text-align:right">${fmt(value)}</span>
    </div>`;
  }

  const typeLabels = {
    textOnly: "Text Only",
    withImage: "With Image",
    withVideo: "With Video",
    withLink: "With Link",
    withQuote: "Quote Tweet",
    threads: "Threads",
  };

  const maxTypeEng = Math.max(...Object.values(data.engByType));
  const maxDayEng = Math.max(...data.bestDays.map((d) => d.avg));

  const overlay = document.createElement("div");
  overlay.id = "tga-report-overlay";
  overlay.innerHTML = `
    <div style="position:fixed;inset:0;background:rgba(0,0,0,0.85);z-index:999999;overflow-y:auto;padding:20px">
      <div style="max-width:720px;margin:0 auto;background:#0f0f0f;border-radius:16px;border:1px solid #2a2a2a;padding:32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#e7e9ea">

        <!-- Header -->
        <div style="display:flex;justify-content:space-between;align-items:start;margin-bottom:24px">
          <div>
            <h1 style="font-size:24px;margin:0;background:linear-gradient(135deg,#1d9bf0,#7856ff);-webkit-background-clip:text;-webkit-text-fill-color:transparent">
              Growth Analysis Report
            </h1>
            <p style="color:#71767b;margin-top:4px;font-size:14px">@${data.username} · ${data.displayName}</p>
          </div>
          <button onclick="this.closest('#tga-report-overlay').remove()" style="background:#1a1a1a;border:1px solid #333;color:#e7e9ea;padding:8px 16px;border-radius:999px;cursor:pointer;font-size:13px">Close ✕</button>
        </div>

        <!-- Stats -->
        <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:24px">
          <div style="background:#1a1a1a;padding:16px;border-radius:12px;text-align:center">
            <div style="font-size:24px;font-weight:700">${fmt(data.followerCount)}</div>
            <div style="font-size:11px;color:#71767b;margin-top:4px">Followers</div>
          </div>
          <div style="background:#1a1a1a;padding:16px;border-radius:12px;text-align:center">
            <div style="font-size:24px;font-weight:700">${data.totalTweetsAnalyzed}</div>
            <div style="font-size:11px;color:#71767b;margin-top:4px">Tweets Analyzed</div>
          </div>
          <div style="background:#1a1a1a;padding:16px;border-radius:12px;text-align:center">
            <div style="font-size:24px;font-weight:700">${fmt(data.avgEngagement)}</div>
            <div style="font-size:11px;color:#71767b;margin-top:4px">Avg Engagement</div>
          </div>
          <div style="background:#1a1a1a;padding:16px;border-radius:12px;text-align:center">
            <div style="font-size:24px;font-weight:700">${fmt(data.avgViews)}</div>
            <div style="font-size:11px;color:#71767b;margin-top:4px">Avg Views</div>
          </div>
        </div>

        <!-- Key Insights -->
        <div style="background:linear-gradient(135deg,rgba(29,155,240,0.1),rgba(120,86,255,0.1));border:1px solid rgba(29,155,240,0.2);padding:20px;border-radius:12px;margin-bottom:24px">
          <h2 style="font-size:16px;margin:0 0 12px 0;color:#1d9bf0">🔑 Key Growth Insights</h2>
          <div style="font-size:14px;line-height:1.8">
            ${data.insights.map((i) => `<div style="margin-bottom:6px">→ ${i}</div>`).join("")}
          </div>
        </div>

        <!-- Content Type Performance -->
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:24px">
          <div style="background:#1a1a1a;padding:20px;border-radius:12px">
            <h3 style="font-size:14px;margin:0 0 12px 0;color:#71767b">Content Type Performance</h3>
            ${Object.entries(data.engByType)
              .filter(([, v]) => v > 0)
              .sort((a, b) => b[1] - a[1])
              .map(([k, v]) => `
                <div style="margin-bottom:8px">
                  <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:2px">
                    <span>${typeLabels[k]}</span>
                    <span style="color:#71767b">${data.contentTypes[k]} posts</span>
                  </div>
                  ${bar(v, maxTypeEng)}
                </div>
              `).join("")}
          </div>

          <div style="background:#1a1a1a;padding:20px;border-radius:12px">
            <h3 style="font-size:14px;margin:0 0 12px 0;color:#71767b">Best Days to Post</h3>
            ${data.bestDays.slice(0, 7).map((d) => `
              <div style="margin-bottom:8px">
                <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:2px">
                  <span>${d.day}</span>
                  <span style="color:#71767b">${d.count} posts</span>
                </div>
                ${bar(d.avg, maxDayEng, d.avg === maxDayEng ? "#00ba7c" : "#1d9bf0")}
              </div>
            `).join("")}
          </div>
        </div>

        <!-- Hook Patterns -->
        <div style="background:#1a1a1a;padding:20px;border-radius:12px;margin-bottom:24px">
          <h3 style="font-size:14px;margin:0 0 12px 0;color:#71767b">Hook Patterns That Work</h3>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
            ${data.hookAnalysis.map((h, i) => `
              <div style="background:#0f0f0f;padding:12px;border-radius:8px;display:flex;justify-content:space-between;align-items:center;${i === 0 ? 'border:1px solid rgba(0,186,124,0.3)' : ''}">
                <div>
                  <div style="font-size:13px;font-weight:600">${h.label}</div>
                  <div style="font-size:11px;color:#71767b">${h.count} posts</div>
                </div>
                <div style="font-size:16px;font-weight:700;color:${i === 0 ? '#00ba7c' : '#e7e9ea'}">${fmt(h.avgEng)}</div>
              </div>
            `).join("")}
          </div>
        </div>

        <!-- Tweet Length Analysis -->
        <div style="background:#1a1a1a;padding:20px;border-radius:12px;margin-bottom:24px">
          <h3 style="font-size:14px;margin:0 0 12px 0;color:#71767b">Tweet Length Impact</h3>
          ${Object.values(data.lengthAnalysis)
            .sort((a, b) => b.avgEng - a.avgEng)
            .map((l) => `
              <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid #222">
                <span style="font-size:13px">${l.label}</span>
                <div style="text-align:right">
                  <span style="font-size:14px;font-weight:600">${fmt(l.avgEng)} avg eng</span>
                  <span style="font-size:11px;color:#71767b;margin-left:8px">(${l.count} posts)</span>
                </div>
              </div>
            `).join("")}
        </div>

        <!-- Top Keywords -->
        <div style="background:#1a1a1a;padding:20px;border-radius:12px;margin-bottom:24px">
          <h3 style="font-size:14px;margin:0 0 12px 0;color:#71767b">Top Performing Topics/Keywords</h3>
          <div style="display:flex;flex-wrap:wrap;gap:8px">
            ${data.topKeywords.slice(0, 15).map((k, i) => `
              <span style="background:${i < 3 ? 'rgba(29,155,240,0.2)' : '#0f0f0f'};border:1px solid ${i < 3 ? 'rgba(29,155,240,0.3)' : '#222'};padding:6px 12px;border-radius:999px;font-size:12px">
                ${k.word} <span style="color:#71767b">(${fmt(k.avgEng)})</span>
              </span>
            `).join("")}
          </div>
        </div>

        <!-- Engagement Trend -->
        ${data.engagementTrend.length > 1 ? `
        <div style="background:#1a1a1a;padding:20px;border-radius:12px;margin-bottom:24px">
          <h3 style="font-size:14px;margin:0 0 12px 0;color:#71767b">Engagement Trend Over Time</h3>
          <div style="display:flex;align-items:flex-end;gap:4px;height:120px;padding-top:8px">
            ${(() => {
              const maxEng = Math.max(...data.engagementTrend.map((m) => m.avgEng));
              return data.engagementTrend.map((m) => {
                const h = maxEng > 0 ? Math.max((m.avgEng / maxEng) * 100, 4) : 4;
                return `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px">
                  <div style="font-size:9px;color:#71767b">${fmt(m.avgEng)}</div>
                  <div style="width:100%;height:${h}px;background:linear-gradient(to top,#1d9bf0,#7856ff);border-radius:4px 4px 0 0;min-width:20px"></div>
                  <div style="font-size:9px;color:#555;transform:rotate(-45deg);white-space:nowrap">${m.month}</div>
                </div>`;
              }).join("");
            })()}
          </div>
          <div style="margin-top:16px;display:flex;gap:16px;justify-content:center">
            ${data.engagementTrend.length > 0 ? `
              <span style="font-size:11px;color:#71767b">Avg posts/mo: ${Math.round(data.engagementTrend.reduce((s, m) => s + m.posts, 0) / data.engagementTrend.length)}</span>
            ` : ''}
          </div>
        </div>
        ` : ''}

        <!-- Top 10 Tweets -->
        <div style="background:#1a1a1a;padding:20px;border-radius:12px;margin-bottom:24px">
          <h3 style="font-size:14px;margin:0 0 12px 0;color:#71767b">Top 10 Highest Performing Tweets</h3>
          ${data.top10.map((t, i) => `
            <div style="padding:12px;background:#0f0f0f;border-radius:8px;margin-bottom:8px;${i === 0 ? 'border:1px solid rgba(0,186,124,0.3)' : ''}">
              <div style="font-size:13px;line-height:1.4;margin-bottom:8px">${t.text}</div>
              <div style="display:flex;gap:16px;font-size:11px;color:#71767b">
                <span>❤️ ${fmt(t.likes)}</span>
                <span>🔁 ${fmt(t.retweets)}</span>
                <span>👁️ ${fmt(t.views)}</span>
                ${t.hasImage ? '<span>📷</span>' : ''}${t.hasVideo ? '<span>🎥</span>' : ''}
                <span style="margin-left:auto">${t.datetime ? new Date(t.datetime).toLocaleDateString() : ''}</span>
              </div>
            </div>
          `).join("")}
        </div>

        <!-- Best Posting Times -->
        ${data.bestHours.length > 0 ? `
        <div style="background:#1a1a1a;padding:20px;border-radius:12px;margin-bottom:24px">
          <h3 style="font-size:14px;margin:0 0 12px 0;color:#71767b">Best Posting Hours (Your Timezone)</h3>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            ${data.bestHours.map((h, i) => `
              <div style="background:#0f0f0f;padding:10px 16px;border-radius:8px;text-align:center;${i === 0 ? 'border:1px solid rgba(0,186,124,0.3)' : ''}">
                <div style="font-size:16px;font-weight:700">${h.hour > 12 ? h.hour - 12 : h.hour === 0 ? 12 : h.hour}${h.hour >= 12 ? 'PM' : 'AM'}</div>
                <div style="font-size:11px;color:#71767b">${fmt(h.avg)} avg eng</div>
              </div>
            `).join("")}
          </div>
        </div>
        ` : ''}

        <!-- Footer -->
        <div style="text-align:center;color:#555;font-size:11px;padding-top:12px;border-top:1px solid #1a1a1a">
          Tweet Growth Analyzer · Analyzed ${data.totalTweetsAnalyzed} tweets from @${data.username}
        </div>

      </div>
    </div>
  `;

  document.body.appendChild(overlay);
}
