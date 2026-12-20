(function () {
      const pages = {
        dashboard: document.getElementById("dashboardPage"),
        accounting: document.getElementById("accountingPage"),
        sales: document.getElementById("salesPage"),
        quotation: document.getElementById("quotationPage"),
        inventory: document.getElementById("inventoryPage"),
        deliveries: document.getElementById("deliveriesPage"),
        customers: document.getElementById("customersPage"),
        reports: document.getElementById("reportsPage"),
        users: document.getElementById("usersPage")
      };
      const pageTitles = {
        dashboard: "ภาพรวม", accounting: "ฝ่ายบัญชี", sales: "เอกสารการขาย", quotation: "สร้างใบเสนอราคา",
        inventory: "คลังสินค้า", deliveries: "ใบออกส่งของ", customers: "ลูกค้า", reports: "รายงาน", users: "ผู้ใช้และสิทธิ์"
      };
      const toast = document.getElementById("toast");
      let toastTimer;
      let csrfToken = "";
      let currentUser = null;
      let selectedCustomer = "";
      let selectedCustomerId = null;
      let currentQuoteId = null;
      let pendingPartialAction = null;
      let customers = [];
      let products = [];
      let minimumStocks = [];
      let reportProductRows = [];
      let activePaymentInvoice = null;

      async function api(path, options) {
        const request = options || {};
        const method = (request.method || "GET").toUpperCase();
        const headers = Object.assign({ Accept: "application/json" }, request.headers || {});
        if (request.body !== undefined) headers["Content-Type"] = "application/json";
        if (method !== "GET" && csrfToken) headers["X-CSRF-Token"] = csrfToken;
        const response = await fetch(path, {
          method: method,
          headers: headers,
          credentials: "same-origin",
          body: request.body === undefined ? undefined : JSON.stringify(request.body)
        });
        const payload = await response.json().catch(function () { return {}; });
        if (!response.ok) {
          const error = new Error(payload.error && payload.error.message || "เกิดข้อผิดพลาดในการเชื่อมต่อ");
          error.status = response.status;
          error.code = payload.error && payload.error.code;
          error.details = payload.error && payload.error.details;
          if (response.status === 401) window.location.replace("/login");
          throw error;
        }
        return payload;
      }

      function todayIso() {
        const date = new Date();
        return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
      }

      function escapeHtml(value) {
        return String(value).replace(/[&<>"']/g, function (character) {
          return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character];
        });
      }

      function showToast(message) {
        toast.textContent = message;
        toast.classList.add("show");
        window.clearTimeout(toastTimer);
        toastTimer = window.setTimeout(function () { toast.classList.remove("show"); }, 2800);
      }

      function showError(error) {
        showToast(error && error.message ? error.message : "เกิดข้อผิดพลาด กรุณาลองอีกครั้ง");
      }

      async function initializeApp() {
        try {
          const sessionInfo = await api("/api/auth/me");
          csrfToken = sessionInfo.csrfToken;
          if (!sessionInfo.authenticated) {
            window.location.replace("/login");
            return;
          }
          currentUser = sessionInfo.user;
          applyRoleVisibility();
          await refreshAll();
          if (currentUser.role === "accountant") {
            navigate("accounting");
            await refreshAccounting();
          } else if (currentUser.role === "store") {
            navigate("deliveries");
          }
        } catch (error) {
          if (error.status !== 401) showError(error);
        }
      }

      document.getElementById("logoutButton").addEventListener("click", async function () {
        try {
          await api("/api/auth/logout", { method: "POST", body: {} });
          window.location.replace("/login");
        } catch (error) {
          showError(error);
        }
      });

      const profileTrigger = document.getElementById("profileTrigger");
      const profileDropdown = document.getElementById("profileDropdown");
      profileTrigger.addEventListener("click", function (event) {
        event.stopPropagation();
        const open = profileDropdown.classList.toggle("open");
        profileTrigger.setAttribute("aria-expanded", open ? "true" : "false");
      });
      document.addEventListener("click", function () {
        profileDropdown.classList.remove("open");
        profileTrigger.setAttribute("aria-expanded", "false");
      });
      document.getElementById("topLogoutButton").addEventListener("click", function () {
        document.getElementById("logoutButton").click();
      });
      document.getElementById("profileSettingsButton").addEventListener("click", function () {
        navigate("users");
        profileDropdown.classList.remove("open");
        profileTrigger.setAttribute("aria-expanded", "false");
      });

      function printView(className) {
        document.body.classList.remove("print-quotation", "print-report", "print-sales");
        document.body.classList.add(className);
        window.print();
      }
      window.addEventListener("afterprint", function () {
        document.body.classList.remove("print-quotation", "print-report", "print-sales");
        document.querySelectorAll(".print-selected").forEach(function (row) { row.classList.remove("print-selected"); });
        document.getElementById("printDocument").hidden = true;
      });

      function navigate(name) {
        const pageName = pages[name] ? name : "dashboard";
        if (currentUser && currentUser.role === "sales" &&
            !["dashboard", "sales", "quotation", "customers", "reports"].includes(pageName)) {
          showToast("บัญชี Sales ดูได้เฉพาะภาพรวม ลูกค้า ใบเสนอราคา เอกสารขาย และรายงานยอดขาย");
          return;
        }
        if (currentUser && currentUser.role === "store" && !["dashboard", "inventory", "deliveries", "reports"].includes(pageName)) {
          showToast("บัญชีฝ่ายคลังดูได้เฉพาะภาพรวม คลังสินค้า ใบออกส่งของ และรายงานสต็อก");
          return;
        }
        if (currentUser && currentUser.role === "accountant" &&
            !["dashboard", "sales", "accounting", "customers", "inventory", "reports"].includes(pageName)) {
          showToast("บัญชีฝ่ายบัญชีเข้าถึงเอกสาร ลูกค้า สต็อกเพื่อดูข้อมูล และข้อมูลการเงิน");
          return;
        }
        if (pageName === "sales") showDocPanel("quotesPanel");
        Object.keys(pages).forEach(function (key) { pages[key].classList.toggle("active", key === pageName); });
        document.querySelectorAll(".nav-item").forEach(function (item) {
          const isSalesParent = item.textContent.indexOf("การขายและเอกสาร") !== -1;
          const active = pageName === "quotation"
            ? item.textContent.indexOf("ใบเสนอราคา") !== -1
            : item.dataset.page === pageName && (pageName !== "sales" || isSalesParent);
          item.classList.toggle("active", active);
        });
        document.querySelectorAll(".view-nav-item").forEach(function (item) {
          item.classList.toggle("active", item.dataset.page === pageName);
        });
        document.getElementById("breadcrumbTitle").textContent = pageTitles[pageName];
        window.scrollTo(0, 0);
      }

      function money(value) {
        return "฿ " + Number(value).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      }

      function addItemRow(productIndex) {
        const product = products[productIndex || 0];
        if (!product) {
          showToast("ยังไม่มีสินค้าในระบบ กรุณาเพิ่มสินค้าก่อน");
          return;
        }
        const row = document.createElement("tr");
        const select = document.createElement("select");
        select.className = "product-select";
        select.setAttribute("aria-label", "เลือกสินค้า");
        products.forEach(function (item, index) {
          const option = document.createElement("option");
          option.value = index;
          option.textContent = item.name;
          select.appendChild(option);
        });
        select.value = String(productIndex || 0);
        const nameCell = document.createElement("td");
        nameCell.appendChild(select);
        const unitCell = document.createElement("td");
        unitCell.className = "unit-cell";
        unitCell.textContent = product.unit;
        const quantityCell = document.createElement("td");
        quantityCell.innerHTML = '<input class="qty" type="number" min="1" value="2" aria-label="จำนวน">';
        const priceCell = document.createElement("td");
        priceCell.innerHTML = '<input class="price" type="number" min="0" step="0.01" value="' + product.price + '" aria-label="ราคาต่อหน่วย">';
        const totalCell = document.createElement("td");
        totalCell.className = "line-total";
        totalCell.textContent = money(product.price * 2);
        const actionCell = document.createElement("td");
        actionCell.innerHTML = '<button class="remove-row" type="button" aria-label="ลบรายการ">×</button>';
        row.append(nameCell, unitCell, quantityCell, priceCell, totalCell, actionCell);
        document.getElementById("itemsBody").appendChild(row);
        updateTotals();
      }

      function updateTotals() {
        let subtotal = 0;
        document.querySelectorAll("#itemsBody tr").forEach(function (row) {
          const quantity = Math.max(0, Number(row.querySelector(".qty").value) || 0);
          const price = Math.max(0, Number(row.querySelector(".price").value) || 0);
          const amount = quantity * price;
          row.querySelector(".line-total").textContent = money(amount);
          subtotal += amount;
        });
        const mode = document.querySelector('input[name="vatMode"]:checked').value;
        const vat = mode === "excluded" ? subtotal * .07 : mode === "included" ? subtotal - (subtotal / 1.07) : 0;
        const total = mode === "included" ? subtotal : subtotal + vat;
        document.getElementById("subtotal").textContent = money(subtotal);
        document.getElementById("vatAmount").textContent = money(vat);
        document.getElementById("vatLabel").textContent = mode === "none" ? "VAT (ไม่คิด)" : mode === "included" ? "VAT 7% (รวมในราคา)" : "VAT 7%";
        document.getElementById("grandTotal").textContent = money(total);
      }

      function openNewQuote() {
        selectedCustomer = "";
        selectedCustomerId = null;
        currentQuoteId = null;
        document.getElementById("customerInput").value = "";
        document.getElementById("customerSelected").classList.remove("show");
        document.getElementById("itemsBody").innerHTML = "";
        document.getElementById("quoteNote").value = "";
        document.querySelector('input[name="vatMode"][value="excluded"]').checked = true;
        addItemRow(0);
        if (products.length > 1) addItemRow(1);
        navigate("quotation");
      }

      function showDocPanel(panelId) {
        document.querySelectorAll(".doc-tab").forEach(function (tab) {
          const active = tab.dataset.docTab === panelId;
          tab.classList.toggle("active", active);
          tab.setAttribute("aria-selected", String(active));
        });
        document.querySelectorAll(".doc-panel").forEach(function (panel) {
          panel.hidden = panel.id !== panelId;
        });
      }

      function addTextCell(row, value, className) {
        const cell = document.createElement("td");
        cell.textContent = value == null ? "" : String(value);
        if (className) cell.className = className;
        row.appendChild(cell);
        return cell;
      }

      function customerTypeLabel(type) {
        return { retail: "ร้านค้าปลีก", wholesale: "ร้านค้าส่ง", company: "บริษัท" }[type] || type;
      }

      function formatDate(value) {
        if (!value) return "—";
        const date = new Date(value.length === 10 ? value + "T00:00:00" : value);
        if (Number.isNaN(date.getTime())) return value;
        return new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", year: "numeric" }).format(date);
      }

      function renderSalesTrend(points, period) {
        const svgNamespace = "http://www.w3.org/2000/svg";
        const path = document.getElementById("salesTrendPath");
        const circles = document.getElementById("salesTrendPoints");
        const labels = document.getElementById("salesTrendLabels");
        circles.replaceChildren();
        labels.replaceChildren();
        const values = Array.isArray(points) ? points : [];
        const maxSales = Math.max(0, ...values.map(function (point) { return Number(point.sales) || 0; }));
        const scaleMax = maxSales || 1;
        const left = 70;
        const right = 680;
        const top = 35;
        const bottom = 170;
        const coordinates = values.map(function (point, index) {
          const x = values.length < 2 ? (left + right) / 2 : left + index / (values.length - 1) * (right - left);
          const sales = Number(point.sales) || 0;
          const y = bottom - sales / scaleMax * (bottom - top);
          return { x: x, y: y, point: point };
        });
        path.setAttribute("d", coordinates.map(function (coordinate, index) {
          return (index ? "L" : "M") + coordinate.x.toFixed(1) + " " + coordinate.y.toFixed(1);
        }).join(" "));
        document.getElementById("salesTrendMaxLabel").textContent = compactMoney(maxSales);
        document.getElementById("salesTrendMidLabel").textContent = compactMoney(maxSales / 2);
        document.getElementById("salesTrendCaption").textContent = period === "year"
          ? "ยอดขายรายเดือนในปีนี้"
          : period === "week" ? "ยอดขายรายวันในสัปดาห์นี้" : "ยอดขายรายวันในเดือนนี้";

        const tickStep = period === "month" ? Math.max(1, Math.ceil(values.length / 7)) : 1;
        coordinates.forEach(function (coordinate, index) {
          const circle = document.createElementNS(svgNamespace, "circle");
          circle.setAttribute("class", "chart-point");
          circle.setAttribute("cx", coordinate.x.toFixed(1));
          circle.setAttribute("cy", coordinate.y.toFixed(1));
          circle.setAttribute("r", "4");
          const date = new Date(coordinate.point.period + (period === "year" ? "-01" : "") + "T00:00:00");
          const pointLabel = period === "year"
            ? new Intl.DateTimeFormat("th-TH", { month: "short" }).format(date)
            : period === "week"
              ? new Intl.DateTimeFormat("th-TH", { weekday: "short" }).format(date)
              : String(date.getDate());
          const title = document.createElementNS(svgNamespace, "title");
          title.textContent = pointLabel + " · " + money(coordinate.point.sales);
          circle.appendChild(title);
          circles.appendChild(circle);

          if (period !== "month" || index % tickStep === 0 || index === coordinates.length - 1) {
            const label = document.createElementNS(svgNamespace, "text");
            label.setAttribute("class", "chart-label");
            label.setAttribute("x", coordinate.x.toFixed(1));
            label.setAttribute("y", "199");
            label.setAttribute("text-anchor", "middle");
            label.textContent = pointLabel;
            labels.appendChild(label);
          }
        });
      }

      function compactMoney(value) {
        const amount = Number(value) || 0;
        if (amount >= 1000000) return "฿" + (amount / 1000000).toFixed(1) + "M";
        if (amount >= 1000) return "฿" + (amount / 1000).toFixed(1) + "k";
        return "฿" + Math.round(amount).toLocaleString("th-TH");
      }

      function renderDashboard(data, period) {
        const selectedPeriod = period || "month";
        const periodLabel = { month: "เดือนนี้", week: "สัปดาห์นี้", year: "ปีนี้" }[selectedPeriod];
        const comparisonLabel = { month: "เดือนก่อน", week: "สัปดาห์ก่อน", year: "ปีก่อน" }[selectedPeriod];
        renderSalesTrend(data.salesTrend, selectedPeriod);
        document.getElementById("salesValue").textContent = money(data.sales);
        document.getElementById("salesPeriodLabel").textContent = "ยอดขาย" + periodLabel;
        const difference = Number(data.sales) - Number(data.previousSales || 0);
        const percentage = data.previousSales ? difference / data.previousSales * 100 : 0;
        document.getElementById("salesComparison").textContent = (difference >= 0 ? "+" : "") + percentage.toFixed(1) + "% เทียบกับช่วงก่อนหน้า";
        document.getElementById("ordersValue").textContent = data.orders + " รายการ";
        document.getElementById("outstandingValue").textContent = money(data.outstanding);
        document.getElementById("outstandingCount").textContent = data.outstandingCount + " ใบแจ้งหนี้";
        if (currentUser && currentUser.role === "sales") {
          document.getElementById("fourthStatLabel").textContent = "ใบเสนอราคาที่ยังไม่แปลง";
          document.getElementById("fourthStatIcon").textContent = "▤";
          document.getElementById("dashboardLowStock").hidden = true;
          document.getElementById("lowStockMetricFoot").hidden = true;
          document.getElementById("salesPendingQuotes").hidden = false;
          document.getElementById("salesPendingQuotes").textContent = data.pendingQuotes + " รายการ";
          document.getElementById("salesQuotesMetricFoot").hidden = false;
          document.getElementById("paidSalesValue").textContent = money(data.paid);
          document.getElementById("summaryOutstandingValue").textContent = money(data.outstanding);
          document.getElementById("pendingQuoteCount").textContent = data.pendingQuotes;
          document.getElementById("overdueInvoiceCount").textContent = data.overdueInvoices;
          document.getElementById("salesChartCurrentLabel").textContent = periodLabel;
          document.getElementById("salesChartPreviousLabel").textContent = comparisonLabel;
          const currentBar = document.getElementById("salesChartCurrent");
          const previousBar = document.getElementById("salesChartPrevious");
          const maxSales = Math.max(Number(data.sales) || 0, Number(data.previousSales) || 0);
          const currentHeight = maxSales ? (Number(data.sales) / maxSales) * 130 : 0;
          const previousHeight = maxSales ? (Number(data.previousSales) / maxSales) * 130 : 0;
          currentBar.setAttribute("y", String(166 - currentHeight));
          currentBar.setAttribute("height", String(currentHeight));
          previousBar.setAttribute("y", String(166 - previousHeight));
          previousBar.setAttribute("height", String(previousHeight));
          return;
        }
        if (currentUser && currentUser.role === "accountant") {
          document.getElementById("fourthStatLabel").textContent = "รับชำระแล้ว";
          document.getElementById("fourthStatIcon").textContent = "฿";
          document.getElementById("dashboardLowStock").hidden = true;
          document.getElementById("lowStockMetricFoot").hidden = true;
          document.getElementById("salesPendingQuotes").hidden = true;
          document.getElementById("salesQuotesMetricFoot").hidden = true;
          document.getElementById("accountingPaidValue").hidden = false;
          document.getElementById("accountingPaidValue").textContent = money(data.paid);
          document.getElementById("accountingPaidFoot").hidden = false;
          document.getElementById("pendingQuotesRow").hidden = true;
          document.getElementById("paidSalesValue").textContent = money(data.paid);
          document.getElementById("summaryOutstandingValue").textContent = money(data.outstanding);
          document.getElementById("overdueInvoiceCount").textContent = data.overdueInvoices;
          document.getElementById("accountingOutstandingValue").textContent = money(data.outstanding);
          document.getElementById("accountingOpenInvoices").textContent = data.outstandingCount + " ใบแจ้งหนี้";
          document.getElementById("accountingPaidTotal").textContent = money(data.paid);
          document.getElementById("accountingOverdueCount").textContent = data.overdueInvoices + " ใบ";
          document.getElementById("salesChartCurrentLabel").textContent = periodLabel;
          document.getElementById("salesChartPreviousLabel").textContent = comparisonLabel;
          const currentBar = document.getElementById("salesChartCurrent");
          const previousBar = document.getElementById("salesChartPrevious");
          const maxSales = Math.max(Number(data.sales) || 0, Number(data.previousSales) || 0);
          const currentHeight = maxSales ? (Number(data.sales) / maxSales) * 130 : 0;
          const previousHeight = maxSales ? (Number(data.previousSales) / maxSales) * 130 : 0;
          currentBar.setAttribute("y", String(166 - currentHeight));
          currentBar.setAttribute("height", String(currentHeight));
          previousBar.setAttribute("y", String(166 - previousHeight));
          previousBar.setAttribute("height", String(previousHeight));
          return;
        }
        document.getElementById("dashboardLowStock").textContent = data.lowStock + " รายการ";
        document.getElementById("inventoryLow").textContent = data.lowStock + " รายการ";
        document.getElementById("dashboardLowStockBadge").textContent = data.lowStock;
        document.getElementById("dashboardLowStock").hidden = false;
        document.getElementById("fourthStatLabel").textContent = "สินค้าใกล้หมด";
        document.getElementById("fourthStatIcon").textContent = "▦";
        document.getElementById("lowStockMetricFoot").hidden = false;
        document.getElementById("salesPendingQuotes").hidden = true;
        document.getElementById("salesQuotesMetricFoot").hidden = true;
        document.getElementById("accountingPaidValue").hidden = true;
        document.getElementById("accountingPaidFoot").hidden = true;
        document.getElementById("pendingQuotesRow").hidden = false;
        document.getElementById("paidSalesValue").textContent = money(data.paid);
        document.getElementById("summaryOutstandingValue").textContent = money(data.outstanding);
        document.getElementById("pendingQuoteCount").textContent = data.pendingQuotes;
        document.getElementById("overdueInvoiceCount").textContent = data.overdueInvoices;
        document.getElementById("salesChartCurrentLabel").textContent = periodLabel;
        document.getElementById("salesChartPreviousLabel").textContent = comparisonLabel;
        const currentBar = document.getElementById("salesChartCurrent");
        const previousBar = document.getElementById("salesChartPrevious");
        const maxSales = Math.max(Number(data.sales) || 0, Number(data.previousSales) || 0);
        const currentHeight = maxSales ? (Number(data.sales) / maxSales) * 130 : 0;
        const previousHeight = maxSales ? (Number(data.previousSales) / maxSales) * 130 : 0;
        currentBar.setAttribute("y", String(166 - currentHeight));
        currentBar.setAttribute("height", String(currentHeight));
        previousBar.setAttribute("y", String(166 - previousHeight));
        previousBar.setAttribute("height", String(previousHeight));
      }

      function renderDashboardLowStock() {
        const body = document.getElementById("dashboardLowStockRows");
        body.replaceChildren();
        const lowStock = products.filter(function (product) { return product.stock < product.minimumStock; }).slice(0, 5);
        lowStock.forEach(function (product) {
          const row = document.createElement("tr");
          const productCell = document.createElement("td");
          const label = document.createElement("div");
          label.className = "product";
          const thumb = document.createElement("span");
          thumb.className = "product-thumb";
          thumb.textContent = "▦";
          const name = document.createElement("span");
          name.textContent = product.name;
          label.append(thumb, name);
          productCell.appendChild(label);
          row.appendChild(productCell);
          addTextCell(row, product.category);
          addTextCell(row, product.stock + " " + product.unit, "stock-low");
          addTextCell(row, product.minimumStock + " " + product.unit);
          const low = product.stock <= product.minimumStock / 2;
          const statusCell = document.createElement("td");
          statusCell.appendChild(statusBadge(low ? "ใกล้หมด" : "ควรสั่งเพิ่ม", low ? "status-overdue" : "status-pending"));
          row.appendChild(statusCell);
          body.appendChild(row);
        });
        if (!lowStock.length) {
          const row = document.createElement("tr");
          const cell = document.createElement("td");
          cell.colSpan = 5;
          cell.className = "empty-note";
          cell.textContent = "ไม่มีสินค้าที่ต่ำกว่าระดับสต็อกขั้นต่ำ";
          row.appendChild(cell);
          body.appendChild(row);
        }
      }

      function renderMonthlyStock(items) {
        const body = document.getElementById("monthlyStockBody");
        body.replaceChildren();
        items.forEach(function (item) {
          const row = document.createElement("tr");
          addTextCell(row, item.productName);
          addTextCell(row, item.currentStock + " " + item.unit, "text-right");
          addTextCell(row, item.imported + " " + item.unit, "text-right");
          addTextCell(row, item.outgoing + " " + item.unit, "text-right");
          addTextCell(row, item.monthEndStock + " " + item.unit, "text-right");
          body.appendChild(row);
        });
        document.getElementById("emptyMonthlyStock").hidden = items.length > 0;
      }

      function currentMonthIso() {
        const now = new Date();
        return now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0");
      }

      async function refreshMonthlyStock() {
        const month = document.getElementById("stockSummaryMonth").value;
        if (!month) return;
        renderMonthlyStock(await api("/api/reports/stock-monthly?month=" + encodeURIComponent(month)));
      }

      function renderDashboardActivity(movements) {
        const list = document.getElementById("dashboardActivityList");
        list.replaceChildren();
        if (!movements.length) {
          const empty = document.createElement("div");
          empty.className = "empty-note";
          empty.textContent = "ยังไม่มีความเคลื่อนไหวในระบบ";
          list.appendChild(empty);
          return;
        }
        movements.forEach(function (movement) {
          const incoming = movement.quantityDelta > 0;
          const entry = document.createElement("div");
          entry.className = "activity";
          const mark = document.createElement("div");
          mark.className = "activity-mark";
          mark.textContent = incoming ? "＋" : movement.type === "adjust" ? "↻" : "−";
          if (!incoming) {
            mark.style.color = "#2563eb";
            mark.style.background = "#eff6ff";
          }
          const text = document.createElement("div");
          text.className = "activity-text";
          const title = document.createElement("strong");
          title.textContent = (incoming ? "รับสินค้าเข้า " : movement.type === "adjust" ? "ปรับสต็อก " : "จ่ายสินค้าออก ") + movement.productName;
          const detail = document.createElement("div");
          detail.textContent = (movement.quantityDelta > 0 ? "+" : "") + movement.quantityDelta + " " + movement.unit + (movement.reference ? " · " + movement.reference : "");
          const time = document.createElement("div");
          time.className = "activity-time";
          time.textContent = formatDate(movement.createdAt) + " · " + (movement.userName || "ระบบ");
          text.append(title, detail, time);
          entry.append(mark, text);
          list.appendChild(entry);
        });
      }

      function renderProducts() {
        const body = document.querySelector("#inventoryTable tbody");
        body.replaceChildren();
        products.forEach(function (product, index) {
          const row = document.createElement("tr");
          row.dataset.index = index;
          row.dataset.productId = product.id;
          row.dataset.category = product.category;
          const nameCell = document.createElement("td");
          const productLabel = document.createElement("div");
          productLabel.className = "product";
          const thumb = document.createElement("span");
          thumb.className = "product-thumb";
          thumb.textContent = "▦";
          const name = document.createElement("span");
          name.textContent = product.name;
          productLabel.append(thumb, name);
          nameCell.appendChild(productLabel);
          row.appendChild(nameCell);
          addTextCell(row, product.category);
          addTextCell(row, product.unit);
          addTextCell(row, product.stock, product.stock < product.minimumStock ? "inventoryQty stock-low" : "inventoryQty stock-ok");
          addTextCell(row, product.minimumStock);
          addTextCell(row, money(product.price));
          const statusCell = document.createElement("td");
          statusCell.className = "inventoryStatus";
          const status = document.createElement("span");
          const low = product.stock < product.minimumStock;
          status.className = "status " + (low ? (product.stock <= product.minimumStock / 2 ? "status-overdue" : "status-pending") : "status-paid");
          status.textContent = low ? (product.stock <= product.minimumStock / 2 ? "ใกล้หมด" : "ควรสั่งเพิ่ม") : "ปกติ";
          statusCell.appendChild(status);
          row.appendChild(statusCell);
          const actions = document.createElement("td");
          if (currentUser && ["admin", "manager", "store"].includes(currentUser.role)) {
            const receive = document.createElement("button");
            receive.className = "inline-action";
            receive.dataset.restock = "";
            receive.textContent = "รับเข้า +10";
            actions.appendChild(receive);
          }
          if (currentUser && currentUser.role === "admin") {
            const edit = document.createElement("button");
            edit.className = "inline-action";
            edit.dataset.productEdit = "";
            edit.style.marginLeft = "5px";
            edit.textContent = "แก้ไข";
            actions.appendChild(edit);
            const remove = document.createElement("button");
            remove.className = "inline-action";
            remove.dataset.productDeactivate = "";
            remove.style.marginLeft = "5px";
            remove.textContent = "ปิดใช้งาน";
            actions.appendChild(remove);
            const deleteButton = document.createElement("button");
            deleteButton.className = "inline-action product-delete-action";
            deleteButton.dataset.productDelete = "";
            deleteButton.style.marginLeft = "5px";
            deleteButton.textContent = "ลบ";
            actions.appendChild(deleteButton);
          }
          row.appendChild(actions);
          body.appendChild(row);
        });
        const categories = Array.from(new Set(products.map(function (product) { return product.category; }))).sort();
        const filter = document.getElementById("categoryFilter");
        const selected = filter.value;
        filter.innerHTML = '<option value="">ทุกหมวดหมู่</option>' + categories.map(function (category) {
          return '<option value="' + escapeHtml(category) + '">' + escapeHtml(category) + "</option>";
        }).join("");
        filter.value = selected;
        const reportFilter = document.getElementById("reportCategory");
        const reportSelected = reportFilter.value;
        reportFilter.innerHTML = '<option value="">ทุกหมวดหมู่</option>' + categories.map(function (category) {
          return '<option value="' + escapeHtml(category) + '">' + escapeHtml(category) + "</option>";
        }).join("");
        reportFilter.value = reportSelected;
        document.getElementById("inventoryLow").textContent = products.filter(function (product) {
          return product.stock < product.minimumStock;
        }).length + " รายการ";
        document.getElementById("inventorySkuCount").firstChild.textContent = products.length + " ";
        document.getElementById("inventoryInStock").firstChild.textContent = products.filter(function (product) {
          return product.stock > 0;
        }).length + " ";
        document.getElementById("inventoryOutOfStock").firstChild.textContent = products.filter(function (product) {
          return product.stock === 0;
        }).length + " ";
        filterInventory();
      }

      function renderCustomers(invoices) {
        const body = document.getElementById("customersBody");
        body.replaceChildren();
        customers.forEach(function (customer) {
          const row = document.createElement("tr");
          row.dataset.customerType = customer.type;
          row.dataset.customerId = customer.id;
          const nameCell = document.createElement("td");
          const label = document.createElement("div");
          label.className = "product";
          const icon = document.createElement("span");
          icon.className = "product-thumb";
          icon.textContent = customer.type === "company" ? "🏢" : "🏪";
          const name = document.createElement("span");
          name.textContent = customer.name;
          label.append(icon, name);
          nameCell.appendChild(label);
          row.appendChild(nameCell);
          addTextCell(row, customer.contactName || "—");
          addTextCell(row, customer.phone || "—");
          addTextCell(row, customerTypeLabel(customer.type));
          addTextCell(row, customer.taxId || "—");
          addTextCell(row, money(customer.balance || 0), "text-right");
          addTextCell(row, customer.lastPurchase ? formatDate(customer.lastPurchase) : "—");
          const actionCell = document.createElement("td");
          if (currentUser && ["admin", "manager", "sales"].includes(currentUser.role)) {
            const edit = document.createElement("button");
            edit.className = "inline-action";
            edit.dataset.customerEdit = "";
            edit.textContent = "แก้ไข";
            actionCell.appendChild(edit);
          }
          if (currentUser && currentUser.role === "admin") {
            const remove = document.createElement("button");
            remove.className = "inline-action";
            remove.dataset.customerDelete = "";
            remove.style.marginLeft = "5px";
            remove.textContent = "ปิดบัญชี";
            actionCell.appendChild(remove);
          }
          row.appendChild(actionCell);
          body.appendChild(row);
        });
        document.getElementById("customerCount").textContent = customers.length + " ราย";
        document.getElementById("companyCustomerCount").textContent = customers.filter(function (customer) { return customer.type === "company"; }).length + " ราย";
        document.getElementById("storeCustomerCount").textContent = customers.filter(function (customer) { return customer.type !== "company"; }).length + " ราย";
        const unpaidInvoices = (invoices || []).filter(function (invoice) { return invoice.balance > 0; });
        document.getElementById("customerOutstandingValue").textContent = money(unpaidInvoices.reduce(function (sum, invoice) { return sum + invoice.balance; }, 0));
        document.getElementById("customerOutstandingCount").textContent = unpaidInvoices.length + " ใบแจ้งหนี้";
        filterCustomers();
      }

      function statusBadge(text, kind) {
        const badge = document.createElement("span");
        badge.className = "status " + kind;
        badge.textContent = text;
        return badge;
      }

      function renderQuotes(quotes) {
        const body = document.getElementById("docsBody");
        body.replaceChildren();
        const labels = { draft: ["รอพิจารณา", "status-pending"], approved: ["อนุมัติแล้ว", "status-paid"], converted: ["แปลงเป็นใบแจ้งหนี้", "status-paid"], cancelled: ["ยกเลิก", "status-overdue"] };
        quotes.forEach(function (quote) {
          const row = document.createElement("tr");
          row.dataset.status = labels[quote.status][0];
          row.dataset.quoteId = quote.id;
          const expiry = formatDate(quote.validUntil);
          addTextCell(row, quote.quoteNo, "doc-id");
          addTextCell(row, quote.customerName);
          addTextCell(row, formatDate(quote.issueDate));
          addTextCell(row, expiry);
          addTextCell(row, money(quote.total), "text-right");
          const statusCell = document.createElement("td");
          statusCell.appendChild(statusBadge(labels[quote.status][0], labels[quote.status][1]));
          row.appendChild(statusCell);
          const actionCell = document.createElement("td");
          const view = document.createElement("button");
          view.className = "button button-light button-small";
          if (currentUser && ["admin", "manager", "sales", "accountant"].includes(currentUser.role)) {
            view.dataset.printDocument = "sales";
            view.textContent = "ดูเอกสาร";
          } else {
            view.dataset.toast = "เปิดเอกสาร " + quote.quoteNo;
            view.textContent = "ดูเอกสาร";
          }
          actionCell.appendChild(view);
          if (quote.status === "draft" && currentUser && ["admin", "manager", "accountant"].includes(currentUser.role)) {
            const approve = document.createElement("button");
            approve.className = "inline-action";
            approve.dataset.quoteApprove = quote.id;
            approve.style.marginLeft = "5px";
            approve.textContent = "อนุมัติ";
            actionCell.appendChild(approve);
          }
          if (["draft", "approved"].includes(quote.status) && currentUser && ["admin", "manager", "accountant"].includes(currentUser.role)) {
            const convert = document.createElement("button");
            convert.className = "inline-action";
            convert.dataset.quoteConvert = quote.id;
            convert.style.marginLeft = "5px";
            convert.textContent = "ออกใบแจ้งหนี้";
            actionCell.appendChild(convert);
          }
          row.appendChild(actionCell);
          body.appendChild(row);
        });
        document.getElementById("docCount").textContent = quotes.length + " รายการ";
        filterDocs();
      }

      function renderInvoices(invoices, normalDocumentTable, accountingTable) {
        const isAccountant = currentUser && currentUser.role === "accountant";
        const useAccountingTable = Boolean(accountingTable) || (isAccountant && !normalDocumentTable);
        const body = document.getElementById(useAccountingTable ? "accountingInvoicesBody" : "invoicesBody");
        body.replaceChildren();
        const labels = { unpaid: ["รอชำระ", "status-pending"], partial: ["ชำระบางส่วน", "status-pending"], paid: ["ชำระแล้ว", "status-paid"] };
        invoices.forEach(function (invoice) {
          const row = document.createElement("tr");
          row.dataset.payment = labels[invoice.status][0];
          row.dataset.invoiceId = invoice.id;
          addTextCell(row, invoice.invoiceNo, "doc-id");
          addTextCell(row, invoice.customerName);
          if (useAccountingTable) addTextCell(row, formatDate(invoice.issueDate));
          addTextCell(row, formatDate(invoice.dueDate));
          addTextCell(row, money(invoice.total), "text-right");
          if (useAccountingTable) {
            addTextCell(row, money(invoice.paid), "text-right");
            addTextCell(row, money(invoice.balance), "text-right");
          }
          const statusCell = document.createElement("td");
          statusCell.appendChild(statusBadge(labels[invoice.status][0], labels[invoice.status][1]));
          row.appendChild(statusCell);
          const actionCell = document.createElement("td");
          const view = document.createElement("button");
          view.className = "inline-action";
          view.dataset.printDocument = "sales";
          view.textContent = "ดูเอกสาร";
          actionCell.appendChild(view);
          if (invoice.balance > 0 && currentUser && ["admin", "manager", "staff", "accountant"].includes(currentUser.role)) {
            const action = document.createElement("button");
            action.className = "inline-action";
            action.dataset.paymentAction = "";
            action.dataset.invoiceId = invoice.id;
            action.dataset.balance = invoice.balance;
            action.textContent = "รับชำระ";
            action.style.marginLeft = "5px";
            actionCell.appendChild(action);
          }
          row.appendChild(actionCell);
          body.appendChild(row);
        });
        if (useAccountingTable) {
          document.getElementById("accountingInvoiceCount").textContent = invoices.length + " รายการ";
          filterAccountingInvoices();
        } else {
          document.getElementById("invoiceCount").textContent = invoices.length + " รายการ";
          filterInvoices();
        }
      }

      function renderDeliveries(deliveries) {
        const body = document.getElementById("deliveriesBody");
        body.replaceChildren();
        deliveries.forEach(function (delivery) {
          const row = document.createElement("tr");
          row.dataset.deliveryStatus = delivery.status;
          row.dataset.deliveryId = delivery.id;
          addTextCell(row, delivery.deliveryNo, "doc-id");
          addTextCell(row, delivery.customerName);
          addTextCell(row, formatDate(delivery.createdAt));
          addTextCell(row, (delivery.pendingItems ? delivery.pendingItems : 0) + " รายการค้าง");
          const statusCell = document.createElement("td");
          const labels = { pending: ["รอยืนยัน", "status-pending"], partial: ["ขาดส่ง " + delivery.pendingItems + " รายการ", "status-overdue"], delivered: ["ส่งครบ", "status-paid"] };
          statusCell.appendChild(statusBadge(labels[delivery.status][0], labels[delivery.status][1]));
          row.appendChild(statusCell);
          const actionCell = document.createElement("td");
          const view = document.createElement("button");
          view.className = "inline-action";
          view.dataset.printDocument = "sales";
          view.textContent = "ดูเอกสาร";
          actionCell.appendChild(view);
          const action = document.createElement("button");
          action.className = "inline-action";
          if (delivery.status !== "delivered" && currentUser && ["admin", "store"].includes(currentUser.role)) {
            action.dataset.deliveryAction = "";
            action.dataset.deliveryId = delivery.id;
            action.textContent = delivery.status === "partial" ? "ยืนยันส่งส่วนที่เหลือ" : "ยืนยันส่ง";
            action.style.marginLeft = "5px";
            actionCell.appendChild(action);
          }
          row.appendChild(actionCell);
          body.appendChild(row);
        });
        document.getElementById("deliveryCount").textContent = deliveries.length + " รายการ";
      }

      function renderStoreDeliveries(deliveries) {
        const body = document.getElementById("storeDeliveriesBody");
        const search = document.getElementById("storeDeliverySearch");
        body.replaceChildren();
        const pending = deliveries.filter(function (delivery) { return delivery.status !== "delivered"; });
        document.getElementById("storeDeliveryCount").textContent = deliveries.length + " รายการ";
        document.getElementById("storePendingDeliveryCount").textContent = pending.length + " รายการ";
        const query = search ? search.value.trim().toLowerCase() : "";
        const visible = deliveries.filter(function (delivery) {
          return !query || (delivery.deliveryNo + " " + delivery.customerName).toLowerCase().includes(query);
        });
        visible.forEach(function (delivery) {
          const row = document.createElement("tr");
          row.dataset.deliveryId = delivery.id;
          addTextCell(row, delivery.deliveryNo, "doc-id");
          addTextCell(row, delivery.customerName);
          addTextCell(row, formatDate(delivery.createdAt));
          addTextCell(row, (delivery.pendingItems ? delivery.pendingItems : 0) + " รายการ");
          const statusCell = document.createElement("td");
          const labels = {
            pending: ["รอจัดส่ง", "status-pending"],
            partial: ["จัดส่งบางส่วน", "status-overdue"],
            delivered: ["จัดส่งครบ", "status-paid"]
          };
          statusCell.appendChild(statusBadge(labels[delivery.status][0], labels[delivery.status][1]));
          row.appendChild(statusCell);
          const actionCell = document.createElement("td");
          const printButton = document.createElement("button");
          printButton.className = "inline-action";
          printButton.dataset.printDocument = "sales";
          printButton.textContent = "ดู / พิมพ์";
          actionCell.appendChild(printButton);
          if (delivery.status !== "delivered") {
            const confirmButton = document.createElement("button");
            confirmButton.className = "inline-action";
            confirmButton.dataset.storeDeliveryAction = "";
            confirmButton.dataset.deliveryId = delivery.id;
            confirmButton.textContent = delivery.status === "partial" ? "ยืนยันส่งส่วนที่เหลือ" : "ยืนยันส่ง";
            confirmButton.style.marginLeft = "5px";
            actionCell.appendChild(confirmButton);
          }
          row.appendChild(actionCell);
          body.appendChild(row);
        });
        document.getElementById("emptyStoreDeliveries").hidden = visible.length !== 0;
      }

      function renderMovements(movements) {
        const body = document.getElementById("movementBody");
        body.replaceChildren();
        movements.forEach(function (movement) {
          const row = document.createElement("tr");
          addTextCell(row, formatDate(movement.createdAt));
          addTextCell(row, movement.productName);
          const typeCell = document.createElement("td");
          const incoming = movement.quantityDelta > 0;
          typeCell.innerHTML = '<span class="movement"><span class="movement-symbol ' + (incoming ? "movement-in" : "movement-out") + '">' + (incoming ? "＋" : "−") + "</span>" + (incoming ? "รับเข้า" : movement.type === "adjust" ? "ปรับยอด" : "จ่ายออก") + "</span>";
          row.appendChild(typeCell);
          addTextCell(row, (movement.quantityDelta > 0 ? "+" : "−") + Math.abs(movement.quantityDelta) + " " + movement.unit, incoming ? "stock-ok" : "stock-low");
          addTextCell(row, movement.reference);
          addTextCell(row, movement.userName || "ระบบ");
          body.appendChild(row);
        });
      }

      function applyRoleVisibility() {
        const isSales = currentUser && currentUser.role === "sales";
        const isAccountant = currentUser && currentUser.role === "accountant";
        const isStore = currentUser && currentUser.role === "store";
        const isStaff = currentUser && currentUser.role === "staff";
        const isManager = currentUser && currentUser.role === "manager";
        const isAdmin = currentUser && currentUser.role === "admin";
        const canManage = currentUser && (currentUser.role === "admin" || currentUser.role === "manager");
        document.body.classList.toggle("sales-role", Boolean(isSales));
        document.body.classList.toggle("accountant-role", Boolean(isAccountant));
        document.body.classList.toggle("store-role", Boolean(isStore));
        document.querySelectorAll("[data-admin-only]").forEach(function (element) {
          element.hidden = !currentUser || currentUser.role !== "admin";
        });
        document.querySelectorAll("[data-manager-only]").forEach(function (element) {
          element.hidden = !canManage &&
            !(isSales && element.hasAttribute("data-sales-access")) &&
            !(isAccountant && element.hasAttribute("data-accounting-access")) &&
            !(isStore && element.hasAttribute("data-stock-access"));
        });
        document.querySelectorAll("[data-sales-access]").forEach(function (element) {
          element.hidden = !(
            isAdmin || isManager || isSales ||
            (isAccountant && element.hasAttribute("data-accounting-access")) ||
            (isStore && element.hasAttribute("data-stock-access"))
          );
        });
        document.querySelectorAll("[data-accounting-role]").forEach(function (element) {
          element.hidden = !canManage && !isAccountant;
        });
        document.querySelectorAll("[data-page]").forEach(function (element) {
          if (isSales && !["dashboard", "sales", "quotation", "customers", "reports"].includes(element.dataset.page)) element.hidden = true;
          if (isStore && !["dashboard", "inventory", "deliveries", "reports"].includes(element.dataset.page)) element.hidden = true;
          if (isAccountant && !["dashboard", "sales", "accounting", "customers", "inventory", "reports"].includes(element.dataset.page)) element.hidden = true;
          if (isStaff && !["dashboard", "sales"].includes(element.dataset.page)) element.hidden = true;
          if (element.hasAttribute("data-store-only") && !isStore) element.hidden = true;
        });
        Object.keys(pages).forEach(function (pageName) {
          pages[pageName].hidden = Boolean(
            (isSales && !["dashboard", "sales", "quotation", "customers", "reports"].includes(pageName)) ||
            (isStore && !["dashboard", "inventory", "deliveries", "reports"].includes(pageName)) ||
            (isAccountant && !["dashboard", "sales", "accounting", "customers", "inventory", "reports"].includes(pageName)) ||
            (isStaff && !["dashboard", "sales"].includes(pageName))
          );
        });
        document.querySelectorAll("[data-action='new-quote']").forEach(function (element) {
          element.hidden = Boolean(isAccountant || isStore);
        });
        document.getElementById("convertInvoice").hidden = Boolean(isSales || isAccountant || isStore);
        document.getElementById("dashboardSalesDocs").hidden = Boolean(isSales || isAccountant || isStore);
        document.getElementById("dashboardAccounting").hidden = !isAccountant;
        document.querySelectorAll("#dashboardPage .stats > .stat-card").forEach(function (element, index) {
          if (isStore) element.hidden = index < 3;
        });
        document.querySelectorAll("#dashboardPage .dashboard-grid").forEach(function (element) {
          element.hidden = Boolean(isStore);
        });
        document.getElementById("openProductDialog").hidden = !currentUser || currentUser.role !== "admin";
        document.getElementById("openStockDialog").hidden = !canManage && !isStore;
        document.getElementById("openStockAdjustDialog").hidden = !canManage && !isStore;
        document.getElementById("stockDateReport").hidden = Boolean(isStore);
        document.querySelectorAll("#dashboardPage .lower-grid").forEach(function (element) { element.hidden = Boolean(isAccountant); });
        document.getElementById("pendingQuotesRow").hidden = Boolean(isAccountant);
        document.getElementById("stockReportCard").hidden = false;
        document.getElementById("stockReportDateFilter").hidden = Boolean(isSales);
        if (isAccountant) {
          document.getElementById("reportsHeading").textContent = "รายงานการเงิน";
          document.getElementById("reportsSubheading").textContent = "เปรียบเทียบยอดขายและมูลค่าการขายตามสินค้า";
        }
        if (isStore) {
          document.getElementById("reportsHeading").textContent = "รายงานคลังสินค้า";
          document.getElementById("reportsSubheading").textContent = "ตรวจยอดสต็อก ณ วันที่และการเคลื่อนไหว";
          document.getElementById("salesReportCard").hidden = true;
          document.getElementById("reportProductCard").hidden = true;
          document.getElementById("compareMode").closest("article").hidden = true;
        }
        document.getElementById("profileName").textContent = currentUser.displayName;
        document.getElementById("profileRole").textContent = currentUser.roleLabel;
        document.getElementById("profileDropdownName").textContent = currentUser.displayName;
        document.getElementById("profileDropdownRole").textContent = currentUser.roleLabel;
        const initial = currentUser.displayName.trim().charAt(0) || "U";
        document.getElementById("profileTrigger").textContent = initial;
        document.getElementById("profileDropdownAvatar").textContent = initial;
        const dateLabel = new Intl.DateTimeFormat("th-TH", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date());
        document.getElementById("todayLabel").textContent = dateLabel;
        document.getElementById("dashboardDate").textContent = dateLabel;
        document.getElementById("dashboardGreeting").innerHTML = "สวัสดี, " + escapeHtml(currentUser.displayName) + ' <span aria-hidden="true">☀</span>';
        document.querySelectorAll(".avatar").forEach(function (avatar) {
          avatar.textContent = currentUser.displayName.trim().charAt(0) || "U";
        });
      }

      async function refreshAll() {
        if (currentUser.role === "sales") {
          const results = await Promise.all([
            api("/api/dashboard?period=" + encodeURIComponent(document.getElementById("periodFilter").value)),
            api("/api/products"),
            api("/api/customers"),
            api("/api/quotes"),
            api("/api/invoices"),
            api("/api/deliveries"),
            api("/api/reports/sales?from=" + todayIso().slice(0, 7) + "-01&to=" + todayIso()),
            api("/api/stock/movements")
          ]);
          renderDashboard(results[0], document.getElementById("periodFilter").value);
          products = results[1];
          minimumStocks = products.map(function (product) { return product.minimumStock; });
          customers = results[2];
          renderQuotes(results[3]);
          renderInvoices(results[4]);
          renderDeliveries(results[5]);
          renderCustomers(results[4]);
          renderDashboardLowStock();
          renderDashboardActivity(results[7]);
          return;
        }
        if (currentUser.role === "store") {
          const results = await Promise.all([
            api("/api/dashboard?period=" + encodeURIComponent(document.getElementById("periodFilter").value)),
            api("/api/products"),
            api("/api/stock/movements"),
            api("/api/reports/stock-monthly?month=" + encodeURIComponent(document.getElementById("stockSummaryMonth").value || currentMonthIso())),
            api("/api/deliveries")
          ]);
          renderDashboard(results[0], document.getElementById("periodFilter").value);
          products = results[1];
          minimumStocks = products.map(function (product) { return product.minimumStock; });
          renderProducts();
          renderDashboardLowStock();
          renderMovements(results[2]);
          renderMonthlyStock(results[3]);
          renderStoreDeliveries(results[4]);
          return;
        }
        if (currentUser.role === "accountant") {
          const period = encodeURIComponent(document.getElementById("periodFilter").value);
          const [dashboard, productsResult, customersResult, quotes, invoices, deliveries, monthlyStock, movements] = await Promise.all([
            api("/api/dashboard?period=" + period),
            api("/api/products"),
            api("/api/customers"),
            api("/api/quotes"),
            api("/api/invoices"),
            api("/api/deliveries"),
            api("/api/reports/stock-monthly?month=" + encodeURIComponent(document.getElementById("stockSummaryMonth").value || currentMonthIso())),
            api("/api/stock/movements")
          ]);
          renderDashboard(dashboard, document.getElementById("periodFilter").value);
          products = productsResult;
          minimumStocks = products.map(function (product) { return product.minimumStock; });
          customers = customersResult;
          await refreshAccounting();
          renderQuotes(quotes);
          renderInvoices(invoices, true);
          renderDeliveries(deliveries);
          renderProducts();
          renderMonthlyStock(monthlyStock);
          renderMovements(movements);
          return;
        }
        const results = await Promise.all([
          api("/api/dashboard"),
          api("/api/products"),
          api("/api/customers"),
          api("/api/quotes"),
          api("/api/invoices"),
          api("/api/deliveries")
        ]);
        renderDashboard(results[0], document.getElementById("periodFilter").value);
        products = results[1];
        minimumStocks = products.map(function (product) { return product.minimumStock; });
        customers = results[2];
        renderProducts();
        renderDashboardLowStock();
        renderCustomers(results[4]);
        renderQuotes(results[3]);
        renderInvoices(results[4]);
        renderDeliveries(results[5]);
        if (currentUser.role !== "staff") {
          const movements = await api("/api/stock/movements");
          renderMovements(movements);
          renderDashboardActivity(movements.slice(0, 3));
          const monthlyStock = await api("/api/reports/stock-monthly?month=" + encodeURIComponent(document.getElementById("stockSummaryMonth").value || currentMonthIso()));
          renderMonthlyStock(monthlyStock);
        } else {
          document.getElementById("movementBody").replaceChildren();
          renderDashboardActivity([]);
        }
      }

      async function refreshAccounting() {
        const results = await Promise.all([
          api("/api/invoices"),
          api("/api/accounting/payments"),
          api("/api/accounting/customer-balances"),
          api("/api/dashboard")
        ]);
        renderInvoices(results[0], false, true);
        document.getElementById("accountingOutstandingValue").textContent = money(results[3].outstanding);
        document.getElementById("accountingOpenInvoices").textContent = results[3].outstandingCount + " ใบแจ้งหนี้";
        document.getElementById("accountingPaidTotal").textContent = money(results[3].paid);
        document.getElementById("accountingOverdueCount").textContent = results[3].overdueInvoices + " ใบ";
        const paymentBody = document.getElementById("accountingPaymentsBody");
        paymentBody.replaceChildren();
        const methods = { cash: "เงินสด", transfer: "โอนเงิน", cheque: "เช็ค", other: "อื่น ๆ" };
        results[1].forEach(function (payment) {
          const row = document.createElement("tr");
          addTextCell(row, payment.receiptNo, "doc-id");
          addTextCell(row, payment.invoiceNo);
          addTextCell(row, payment.customerName);
          addTextCell(row, formatDate(payment.paymentDate));
          addTextCell(row, methods[payment.method] || payment.method);
          addTextCell(row, money(payment.amount), "text-right");
          const actionCell = document.createElement("td");
          const printButton = document.createElement("button");
          printButton.className = "inline-action";
          printButton.textContent = "ดูใบเสร็จ";
          printButton.addEventListener("click", function () {
            openDocumentPrint("invoice", payment.invoiceId, { receipt: payment }).catch(showError);
          });
          actionCell.appendChild(printButton);
          row.appendChild(actionCell);
          paymentBody.appendChild(row);
        });
        document.getElementById("emptyAccountingPayments").hidden = results[1].length > 0;
        const balanceBody = document.getElementById("accountingBalancesBody");
        balanceBody.replaceChildren();
        results[2].forEach(function (customer) {
          const row = document.createElement("tr");
          addTextCell(row, customer.name);
          addTextCell(row, customer.outstandingInvoices, "text-right");
          addTextCell(row, money(customer.balance), "text-right");
          balanceBody.appendChild(row);
        });
        document.getElementById("accountingBalanceTotal").textContent = money(results[2].reduce(function (total, customer) {
          return total + Number(customer.balance);
        }, 0));
        document.getElementById("emptyAccountingBalances").hidden = results[2].length > 0;
      }

      async function refreshUsers() {
        const users = await api("/api/auth/users");
        const body = document.getElementById("usersBody");
        body.replaceChildren();
        users.forEach(function (user) {
          const row = document.createElement("tr");
          addTextCell(row, user.username);
          addTextCell(row, user.displayName);
          addTextCell(row, user.roleLabel);
          const statusCell = document.createElement("td");
          statusCell.appendChild(statusBadge(user.active ? "ใช้งาน" : "ปิดใช้งาน", user.active ? "status-paid" : "status-overdue"));
          row.appendChild(statusCell);
          const actionCell = document.createElement("td");
          if (user.id !== currentUser.id && user.role !== "admin") {
            const button = document.createElement("button");
            button.className = "inline-action";
            button.dataset.userId = user.id;
            button.dataset.userActive = String(!user.active);
            button.textContent = user.active ? "ปิดใช้งาน" : "เปิดใช้งาน";
            actionCell.appendChild(button);
          }
          row.appendChild(actionCell);
          body.appendChild(row);
        });
      }

      document.querySelectorAll("[data-page]").forEach(function (button) {
        button.addEventListener("click", function () {
          const target = button.dataset.page;
          navigate(target);
          if (target === "sales") refreshAll().catch(showError);
          if (target === "accounting") refreshAccounting().catch(showError);
          if (target === "users") refreshUsers().catch(showError);
          if (target === "reports") refreshReports().catch(showError);
        });
      });
      document.querySelectorAll("[data-action='new-quote'], #newQuoteButton").forEach(function (button) {
        button.addEventListener("click", openNewQuote);
      });
      document.querySelectorAll(".doc-tab").forEach(function (tab) {
        tab.addEventListener("click", function () { showDocPanel(tab.dataset.docTab); });
      });
      document.getElementById("docsBody").addEventListener("click", async function (event) {
        const approve = event.target.closest("[data-quote-approve]");
        if (approve) {
          try {
            await api("/api/quotes/" + approve.dataset.quoteApprove + "/status", { method: "PATCH", body: { status: "approved" } });
            await refreshAll();
            showToast("อนุมัติใบเสนอราคาแล้ว");
          } catch (error) {
            showError(error);
          }
          return;
        }
        const convert = event.target.closest("[data-quote-convert]");
        if (convert) convertQuote(convert.dataset.quoteConvert, false);
      });
      document.getElementById("openUserDialog").addEventListener("click", function () {
        document.getElementById("userForm").reset();
        document.getElementById("userDialog").showModal();
      });
      document.getElementById("userForm").addEventListener("submit", async function (event) {
        event.preventDefault();
        try {
          await api("/api/auth/users", {
            method: "POST",
            body: {
              username: document.getElementById("newUsername").value.trim(),
              displayName: document.getElementById("newDisplayName").value.trim(),
              password: document.getElementById("newUserPassword").value,
              role: document.getElementById("newUserRole").value
            }
          });
          document.getElementById("userDialog").close();
          await refreshUsers();
          showToast("สร้างบัญชีผู้ใช้แล้ว");
        } catch (error) {
          showError(error);
        }
      });
      document.getElementById("usersBody").addEventListener("click", async function (event) {
        const button = event.target.closest("[data-user-id]");
        if (!button) return;
        try {
          await api("/api/auth/users/" + button.dataset.userId + "/active", {
            method: "PATCH",
            body: { active: button.dataset.userActive === "true" }
          });
          await refreshUsers();
          showToast("อัปเดตสถานะผู้ใช้แล้ว");
        } catch (error) {
          showError(error);
        }
      });
      function documentStatusLabel(type, status) {
        if (type === "quote") return {draft:"รอพิจารณา",approved:"อนุมัติแล้ว",converted:"แปลงเป็นใบแจ้งหนี้",cancelled:"ยกเลิก"}[status] || status;
        if (type === "invoice") return {unpaid:"รอชำระ",partial:"ชำระบางส่วน",paid:"ชำระแล้ว"}[status] || status;
        return {pending:"รอยืนยัน",partial:"จัดส่งบางส่วน",delivered:"จัดส่งครบ"}[status] || status;
      }

      async function openDocumentPrint(type, id, options) {
        if (!id) throw new Error("ไม่พบรหัสเอกสาร");
        const endpoint = type === "quote" ? "/api/quotes/" : type === "invoice" ? "/api/invoices/" : "/api/deliveries/";
        const data = await api(endpoint + encodeURIComponent(id));
        const printDocument = document.getElementById("printDocument");
        const receipt = options && options.receipt;
        const paymentMethods = { cash: "เงินสด", transfer: "โอนเงิน", cheque: "เช็ค", other: "อื่น ๆ" };
        const isReceipt = Boolean(receipt) || (type === "invoice" && data.status === "paid");
        const title = type === "quote" ? "ใบเสนอราคา" : type === "invoice" ? (isReceipt ? "ใบเสร็จรับเงิน" : "ใบแจ้งหนี้") : "ใบส่งสินค้า";
        const number = receipt
          ? receipt.receiptNo
          : type === "quote"
          ? data.quoteNo
          : type === "invoice"
            ? (isReceipt && data.payments && data.payments.length ? data.payments[data.payments.length - 1].receiptNo : data.invoiceNo)
            : data.deliveryNo;
        const issueDate = data.issueDate || data.createdAt;
        const items = data.items || [];
        const itemRows = items.map(function (item, index) {
          const quantity = type === "delivery" ? (item.quantityShipped || 0) : item.quantity;
          return "<tr><td class=\"print-number\">" + (index + 1) +
            "</td><td>" + escapeHtml(item.productName) +
            "</td><td>" + escapeHtml(item.unit) +
            "</td><td class=\"print-right\">" + Number(quantity).toLocaleString("th-TH") +
            "</td><td class=\"print-right\">" + money(item.unitPrice) +
            "</td><td class=\"print-right\">" + money(item.lineTotal || (Number(quantity) * Number(item.unitPrice))) +
            "</td></tr>";
        }).join("");
        let summary = "";
        if (type !== "delivery") {
          summary = '<div class="print-summary">' +
            '<div><span>รวมเงินสินค้า</span><strong>' + money(data.subtotal) + '</strong></div>' +
            '<div><span>ภาษีมูลค่าเพิ่ม</span><strong>' + money(data.vat) + '</strong></div>' +
            '<div class="print-grand"><span>ยอดสุทธิ</span><strong>' + money(data.total) + '</strong></div>' +
            (receipt ? '<div><span>จำนวนเงินที่รับชำระครั้งนี้</span><strong>' + money(receipt.amount) + '</strong></div>' : "") +
            (type === "invoice" ? '<div><span>ชำระแล้ว</span><strong>' + money(data.paid) + '</strong></div><div><span>ยอดคงค้าง</span><strong>' + money(data.balance) + '</strong></div>' : "") +
            "</div>";
        }
        const documentHtml =
          '<div class="print-sheet">' +
            '<header class="print-header">' +
              '<div><div class="print-brand">CHAROENSUP</div><div class="print-brand-sub">WEALTH MANAGER</div></div>' +
              '<div class="print-doc-title"><h1>' + title + '</h1><strong>' + escapeHtml(number) + '</strong></div>' +
            '</header>' +
            '<div class="print-meta">' +
              '<div><span>ลูกค้า</span><strong>' + escapeHtml(data.customerName) + '</strong>' +
                (data.taxId ? "<small>เลขประจำตัวผู้เสียภาษี " + escapeHtml(data.taxId) + "</small>" : "") +
                (data.address ? "<small>" + escapeHtml(data.address) + "</small>" : "") +
                (data.phone ? "<small>โทร " + escapeHtml(data.phone) + "</small>" : "") +
              '</div>' +
              '<div><span>วันที่ออกเอกสาร</span><strong>' + formatDate(issueDate) + '</strong>' +
                (data.validUntil ? "<small>ใช้ได้ถึง " + formatDate(data.validUntil) + "</small>" : "") +
                (data.dueDate ? "<small>ครบกำหนด " + formatDate(data.dueDate) + "</small>" : "") +
                (receipt ? "<small>วันที่รับชำระ " + formatDate(receipt.paymentDate) + "</small>" : "") +
                (receipt ? "<small>ช่องทาง " + escapeHtml(paymentMethods[receipt.method] || receipt.method) + "</small>" : "") +
                "<small>สถานะ " + documentStatusLabel(type, data.status) + "</small>" +
              '</div>' +
            '</div>' +
            '<table class="print-table"><thead><tr><th>ลำดับ</th><th>รายการ</th><th>หน่วย</th><th class="print-right">จำนวน</th><th class="print-right">ราคา/หน่วย</th><th class="print-right">จำนวนเงิน</th></tr></thead><tbody>' +
            itemRows + "</tbody></table>" +
            summary +
            (data.note ? '<div class="print-note"><strong>หมายเหตุ</strong><p>' + escapeHtml(data.note) + "</p></div>" : "") +
            '<footer class="print-footer"><div><span>ผู้จัดทำ</span><div class="print-signature"></div></div><div><span>ผู้รับเอกสาร</span><div class="print-signature"></div></div></footer>' +
          '</div>';
        printDocument.innerHTML = documentHtml;
        printDocument.hidden = true;
        document.getElementById("documentPreviewContent").innerHTML = documentHtml;
        document.getElementById("documentPreviewTitle").textContent = title + " " + number;
        document.getElementById("documentPreviewDialog").showModal();
      }

      function closeDocumentPreview() {
        const dialog = document.getElementById("documentPreviewDialog");
        if (dialog.open) dialog.close();
      }

      document.getElementById("closeDocumentPreview").addEventListener("click", closeDocumentPreview);
      document.getElementById("closeDocumentPreviewFooter").addEventListener("click", closeDocumentPreview);
      document.getElementById("printDocumentPreview").addEventListener("click", function () {
        const preview = document.getElementById("documentPreviewContent");
        const printDocument = document.getElementById("printDocument");
        printDocument.innerHTML = preview.innerHTML;
        printDocument.hidden = false;
        closeDocumentPreview();
        printView("print-sales");
      });

      document.addEventListener("click", function (event) {
        const button = event.target.closest("[data-toast]");
        if (button) showToast(button.dataset.toast);
        const printButton = event.target.closest("[data-print-document]");
        if (printButton) {
          const row = printButton.closest("tr");
          const panel = printButton.closest(".doc-panel");
          let type = "quote";
          let id = row && row.dataset.quoteId;
          if (row && row.dataset.invoiceId) {
            type = "invoice";
            id = row.dataset.invoiceId;
          } else if (row && row.dataset.deliveryId) {
            type = "delivery";
            id = row.dataset.deliveryId;
          } else if (panel && panel.id === "invoicesPanel") {
            type = "invoice";
            id = row && row.dataset.invoiceId;
          } else if (panel && panel.id === "deliveriesPanel") {
            type = "delivery";
            id = row && row.dataset.deliveryId;
          }
          openDocumentPrint(type, id).catch(showError);
        }
      });
      document.getElementById("addLine").addEventListener("click", function () { addItemRow(0); });
      document.getElementById("itemsBody").addEventListener("input", updateTotals);
      document.getElementById("itemsBody").addEventListener("change", function (event) {
        if (event.target.classList.contains("product-select")) {
          const row = event.target.closest("tr");
          const product = products[Number(event.target.value)];
          row.querySelector(".unit-cell").textContent = product.unit;
          row.querySelector(".price").value = product.price;
          updateTotals();
        }
      });
      document.getElementById("itemsBody").addEventListener("click", function (event) {
        if (event.target.classList.contains("remove-row")) {
          const rows = document.querySelectorAll("#itemsBody tr");
          if (rows.length === 1) { showToast("ต้องมีสินค้าอย่างน้อย 1 รายการ"); return; }
          event.target.closest("tr").remove();
          updateTotals();
        }
      });
      document.querySelectorAll('input[name="vatMode"]').forEach(function (radio) { radio.addEventListener("change", updateTotals); });

      const customerInput = document.getElementById("customerInput");
      const customerResults = document.getElementById("customerResults");
      function renderCustomerSuggestions() {
        const query = customerInput.value.trim().toLowerCase();
        const matches = customers.filter(function (customer) {
          return [customer.name, customer.contactName, customer.phone, customer.taxId]
            .filter(Boolean)
            .some(function (value) { return String(value).toLowerCase().includes(query); });
        });
        customerResults.innerHTML = matches.map(function (customer) {
          const detail = [customer.contactName, customer.phone].filter(Boolean).join(" · ");
          return '<button class="customer-result" type="button" data-customer-id="' + customer.id + '"><strong>' + escapeHtml(customer.name) + '</strong><span>' + escapeHtml(detail) + '</span></button>';
        }).join("") || '<div class="empty-note">ไม่พบรายชื่อลูกค้า</div>';
        customerResults.classList.add("show");
        selectedCustomer = "";
        selectedCustomerId = null;
        document.getElementById("customerSelected").classList.remove("show");
      }
      customerInput.addEventListener("focus", renderCustomerSuggestions);
      customerInput.addEventListener("input", function () {
        renderCustomerSuggestions();
      });
      document.addEventListener("click", function (event) {
        if (!event.target.closest(".customer-search")) {
          customerResults.classList.remove("show");
        }
      });
      customerInput.addEventListener("focus", function () {
        if (customerInput.value.trim()) customerInput.dispatchEvent(new Event("input"));
      });
      customerResults.addEventListener("click", function (event) {
        const choice = event.target.closest("[data-customer-id]");
        if (!choice) return;
        const customer = customers.find(function (item) { return item.id === Number(choice.dataset.customerId); });
        if (!customer) return;
        selectedCustomer = customer.name;
        selectedCustomerId = customer.id;
        customerInput.value = selectedCustomer;
        customerResults.classList.remove("show");
        const detail = [customer.contactName, customer.phone].filter(Boolean).join(" · ");
        const selected = document.getElementById("customerSelected");
        selected.textContent = "✓  " + selectedCustomer + "  ·  " + detail;
        selected.classList.add("show");
      });
      document.addEventListener("click", function (event) {
        if (!event.target.closest(".customer-search")) customerResults.classList.remove("show");
      });

      async function saveCurrentQuote() {
        if (!selectedCustomerId) {
          customerInput.focus();
          throw new Error("กรุณาเลือกลูกค้าก่อนบันทึกใบเสนอราคา");
        }
        if (currentQuoteId) return currentQuoteId;
        const items = Array.from(document.querySelectorAll("#itemsBody tr")).map(function (row) {
          const product = products[Number(row.querySelector(".product-select").value)];
          return {
            productId: product.id,
            quantity: Number(row.querySelector(".qty").value),
            unitPrice: Number(row.querySelector(".price").value)
          };
        });
        const result = await api("/api/quotes", {
          method: "POST",
          body: {
            customerId: selectedCustomerId,
            issueDate: document.getElementById("quoteDate").value,
            validUntil: document.getElementById("validDate").value,
            vatMode: document.querySelector('input[name="vatMode"]:checked').value,
            note: document.getElementById("quoteNote").value,
            items: items
          }
        });
        currentQuoteId = result.id;
        return currentQuoteId;
      }

      document.getElementById("saveQuote").addEventListener("click", async function () {
        try {
          await saveCurrentQuote();
          await refreshAll();
          navigate("sales");
          showToast("บันทึกใบเสนอราคาเรียบร้อยแล้ว");
        } catch (error) {
          showError(error);
        }
      });
      document.getElementById("printQuote").addEventListener("click", async function () {
        try {
          const quoteId = await saveCurrentQuote();
          await openDocumentPrint("quote", quoteId);
        } catch (error) {
          showError(error);
        }
      });
      function showStockWarning(items, onPartial) {
        const warning = document.getElementById("stockWarningItems");
        warning.replaceChildren();
        const list = document.createElement("ul");
        list.style.margin = "0";
        list.style.paddingLeft = "18px";
        items.forEach(function (item) {
          const entry = document.createElement("li");
          entry.textContent = item.productName + " · ต้องการ " + item.requested + " แต่มี " + item.available + " " + item.unit;
          list.appendChild(entry);
        });
        warning.appendChild(list);
        pendingPartialAction = onPartial;
        document.getElementById("stockWarningDialog").showModal();
      }

      async function convertQuote(quoteId, partial) {
        try {
          const result = await api("/api/quotes/" + quoteId + "/convert", {
            method: "POST",
            body: { partial: Boolean(partial) }
          });
          document.getElementById("stockWarningDialog").close();
          await refreshAll();
          navigate("sales");
          showDocPanel("invoicesPanel");
          showToast(result.partial
            ? "สร้างใบแจ้งหนี้แล้ว · ส่งตามสต็อกที่มี และบันทึกจำนวนค้างส่ง"
            : "สร้างใบแจ้งหนี้และตัดสต็อกเรียบร้อยแล้ว");
        } catch (error) {
          if (error.code === "INSUFFICIENT_STOCK" && error.details && error.details.items) {
            showStockWarning(error.details.items, function () { return convertQuote(quoteId, true); });
          } else {
            showError(error);
          }
        }
      }

      async function convertCurrentQuote() {
        const quoteId = await saveCurrentQuote();
        await convertQuote(quoteId, false);
      }

      document.getElementById("convertInvoice").addEventListener("click", function () {
        if (currentUser && currentUser.role === "sales") {
          showToast("Sales สร้างใบเสนอราคาได้ แต่ไม่สามารถแปลงเป็นใบแจ้งหนี้");
          return;
        }
        convertCurrentQuote().catch(showError);
      });
      document.getElementById("sendAvailable").addEventListener("click", function () {
        if (!pendingPartialAction) return;
        const action = pendingPartialAction;
        pendingPartialAction = null;
        action();
      });

      document.querySelectorAll("[data-close-dialog]").forEach(function (button) {
        button.addEventListener("click", function () {
          document.getElementById(button.dataset.closeDialog).close();
        });
      });
      document.getElementById("openStockDialog").addEventListener("click", function () {
        const select = document.getElementById("stockProduct");
        select.innerHTML = products.map(function (product, index) {
          return '<option value="' + index + '">' + escapeHtml(product.name) + " · คงเหลือ " + product.stock + " " + product.unit + "</option>";
        }).join("");
        document.getElementById("stockQuantity").value = 10;
        document.getElementById("stockReference").value = "";
        document.getElementById("stockDialog").showModal();
      });
      document.getElementById("stockForm").addEventListener("submit", function (event) {
        event.preventDefault();
        const quantity = Number(document.getElementById("stockQuantity").value);
        if (!Number.isInteger(quantity) || quantity <= 0) {
          showToast("จำนวนรับเข้าต้องเป็นจำนวนเต็มมากกว่า 0");
          return;
        }
        const product = products[Number(document.getElementById("stockProduct").value)];
        api("/api/stock/receive", {
          method: "POST",
          body: { productId: product.id, quantity: quantity, reference: document.getElementById("stockReference").value.trim() }
        }).then(async function () {
          document.getElementById("stockDialog").close();
          await refreshAll();
          showToast("บันทึกรับสินค้าเข้าคลังแล้ว");
        }).catch(showError);
      });
      document.getElementById("openStockAdjustDialog").addEventListener("click", function () {
        const select = document.getElementById("adjustStockProduct");
        select.innerHTML = products.map(function (product) {
          return '<option value="' + product.id + '">' + escapeHtml(product.name) + " · คงเหลือ " + product.stock + " " + product.unit + "</option>";
        }).join("");
        document.getElementById("countedStock").value = "";
        document.getElementById("adjustStockReference").value = "";
        document.getElementById("stockAdjustDialog").showModal();
      });
      document.getElementById("stockAdjustForm").addEventListener("submit", async function (event) {
        event.preventDefault();
        const newStock = Number(document.getElementById("countedStock").value);
        if (!Number.isInteger(newStock) || newStock < 0) {
          showToast("ยอดตรวจนับต้องเป็นจำนวนเต็มตั้งแต่ 0 ขึ้นไป");
          return;
        }
        try {
          await api("/api/stock/adjust", {
            method: "POST",
            body: {
              productId: Number(document.getElementById("adjustStockProduct").value),
              newStock: newStock,
              reference: document.getElementById("adjustStockReference").value.trim()
            }
          });
          document.getElementById("stockAdjustDialog").close();
          await refreshAll();
          showToast("บันทึกยอดตรวจนับแล้ว");
        } catch (error) {
          showError(error);
        }
      });
      document.getElementById("inventoryTable").addEventListener("click", function (event) {
        const button = event.target.closest("[data-restock]");
        if (!button) return;
        const row = button.closest("tr");
        const product = products[Number(row.dataset.index)];
        api("/api/stock/receive", {
          method: "POST",
          body: { productId: product.id, quantity: 10, reference: "รับสินค้าเข้าคลัง" }
        }).then(async function () {
          await refreshAll();
          showToast("รับสินค้าเข้าเพิ่ม 10 หน่วยแล้ว");
        }).catch(showError);
      });

      function filterInventory() {
        const query = document.getElementById("inventorySearch").value.trim().toLowerCase();
        const category = document.getElementById("categoryFilter").value;
        let visible = 0;
        document.querySelectorAll("#inventoryTable tbody tr").forEach(function (row) {
          const matches = row.textContent.toLowerCase().indexOf(query) !== -1 && (!category || row.dataset.category === category);
          row.hidden = !matches;
          if (matches) visible++;
        });
        document.getElementById("emptyInventory").hidden = visible !== 0;
      }
      document.getElementById("inventorySearch").addEventListener("input", filterInventory);
      document.getElementById("categoryFilter").addEventListener("change", filterInventory);

      document.getElementById("openProductDialog").addEventListener("click", function () {
        document.getElementById("productForm").reset();
        document.getElementById("productId").value = "";
        document.getElementById("productDialogTitle").textContent = "เพิ่มสินค้า";
        document.getElementById("productDialog").showModal();
      });
      document.getElementById("inventoryTable").addEventListener("click", function (event) {
        const edit = event.target.closest("[data-product-edit]");
        if (edit) {
          const row = edit.closest("tr");
          const product = products[Number(row.dataset.index)];
          document.getElementById("productId").value = product.id;
          document.getElementById("productName").value = product.name;
          document.getElementById("productCategory").value = product.category;
          document.getElementById("productUnit").value = product.unit;
          document.getElementById("productPrice").value = product.price;
          document.getElementById("productMinimum").value = product.minimumStock;
          document.getElementById("productDialogTitle").textContent = "แก้ไขสินค้า";
          document.getElementById("productDialog").showModal();
          return;
        }
        const deactivate = event.target.closest("[data-product-deactivate]");
        if (deactivate) {
          const row = deactivate.closest("tr");
          const product = products[Number(row.dataset.index)];
          if (!window.confirm("ปิดใช้งานสินค้า " + product.name + " ใช่หรือไม่?")) return;
          api("/api/products/" + product.id + "/deactivate", { method: "POST", body: {} })
            .then(refreshAll).catch(showError);
          return;
        }
        const deleteButton = event.target.closest("[data-product-delete]");
        if (!deleteButton) return;
        const row = deleteButton.closest("tr");
        const product = products[Number(row.dataset.index)];
        if (!window.confirm("ลบสินค้า " + product.name + " อย่างถาวรหรือไม่? ลบได้เฉพาะสินค้าที่ไม่มีประวัติและไม่มีสต็อกคงเหลือ")) return;
        api("/api/products/" + product.id, { method: "DELETE", body: {} })
          .then(async function () {
            await refreshAll();
            showToast("ลบสินค้าเรียบร้อยแล้ว");
          }).catch(showError);
      });
      document.getElementById("productForm").addEventListener("submit", function (event) {
        event.preventDefault();
        const id = document.getElementById("productId").value;
        const body = {
          name: document.getElementById("productName").value.trim(),
          category: document.getElementById("productCategory").value.trim(),
          unit: document.getElementById("productUnit").value.trim(),
          price: Number(document.getElementById("productPrice").value),
          minimumStock: Number(document.getElementById("productMinimum").value)
        };
        api(id ? "/api/products/" + id : "/api/products", { method: id ? "PUT" : "POST", body: body })
          .then(async function () {
            document.getElementById("productDialog").close();
            await refreshAll();
            showToast(id ? "อัปเดตข้อมูลสินค้าแล้ว" : "เพิ่มสินค้าเรียบร้อยแล้ว");
          }).catch(showError);
      });

      document.getElementById("openCustomerDialog").addEventListener("click", function () {
        document.getElementById("customerForm").reset();
        document.getElementById("customerForm").dataset.id = "";
        document.getElementById("newCustomerName").disabled = false;
        document.querySelector("#customerForm .dialog-heading h2").textContent = "เพิ่มข้อมูลลูกค้า";
        document.getElementById("customerDialog").showModal();
      });
      document.getElementById("customersBody").addEventListener("click", function (event) {
        const row = event.target.closest("tr");
        if (!row) return;
        const customer = customers.find(function (item) { return item.id === Number(row.dataset.customerId); });
        if (!customer) return;
        if (event.target.closest("[data-customer-edit]")) {
          document.getElementById("customerForm").reset();
          document.getElementById("customerForm").dataset.id = customer.id;
          document.querySelector("#customerForm .dialog-heading h2").textContent = "แก้ไขข้อมูลลูกค้า";
          document.getElementById("newCustomerName").value = customer.name;
          document.getElementById("newCustomerName").disabled = true;
          document.getElementById("newCustomerContact").value = customer.contactName;
          document.getElementById("newCustomerPhone").value = customer.phone;
          document.getElementById("newCustomerType").value = customer.type;
          document.getElementById("newCustomerTax").value = customer.taxId;
          document.getElementById("customerDialog").showModal();
          return;
        }
        if (event.target.closest("[data-customer-delete]")) {
          if (!window.confirm("ปิดใช้งานลูกค้า " + customer.name + " ใช่หรือไม่?")) return;
          api("/api/customers/" + customer.id, { method: "DELETE", body: {} })
            .then(refreshAll).catch(showError);
        }
      });
      document.getElementById("customerForm").addEventListener("submit", async function (event) {
        event.preventDefault();
        const name = document.getElementById("newCustomerName").value.trim();
        if (!name) return;
        const contact = document.getElementById("newCustomerContact").value.trim() || "ไม่ระบุ";
        const phone = document.getElementById("newCustomerPhone").value.trim();
        const type = document.getElementById("newCustomerType").value;
        const taxId = document.getElementById("newCustomerTax").value.trim();
        const id = this.dataset.id;
        try {
          await api(id ? "/api/customers/" + id : "/api/customers", {
            method: id ? "PUT" : "POST",
            body: { name: name, contactName: contact, phone: phone, taxId: taxId, type: type, address: "" }
          });
          document.getElementById("customerDialog").close();
          await refreshAll();
          showToast(id ? "อัปเดตข้อมูลลูกค้าแล้ว" : "เพิ่มข้อมูลลูกค้าเรียบร้อยแล้ว");
        } catch (error) {
          showError(error);
        }
      });
      function filterCustomers() {
        const query = document.getElementById("customerSearch").value.trim().toLowerCase();
        const type = document.getElementById("customerTypeFilter").value;
        let visible = 0;
        document.querySelectorAll("#customersBody tr").forEach(function (row) {
          const matches = row.textContent.toLowerCase().indexOf(query) !== -1 && (!type || row.dataset.customerType === type);
          row.hidden = !matches;
          if (matches) visible++;
        });
        document.getElementById("emptyCustomers").hidden = visible !== 0;
      }
      document.getElementById("customerSearch").addEventListener("input", filterCustomers);
      document.getElementById("customerTypeFilter").addEventListener("change", filterCustomers);

      function startInvoicePayment(event) {
        const button = event.target.closest("[data-payment-action]");
        if (!button) return;
        activePaymentInvoice = button.dataset.invoiceId;
        document.getElementById("paymentInvoiceId").value = activePaymentInvoice;
        document.getElementById("paymentInvoiceLabel").textContent = "คงค้าง " + money(button.dataset.balance);
        document.getElementById("paymentAmount").value = button.dataset.balance;
        document.getElementById("paymentAmount").max = button.dataset.balance;
        document.getElementById("paymentDate").value = todayIso();
        document.getElementById("paymentDialog").showModal();
      }
      document.getElementById("invoicesBody").addEventListener("click", startInvoicePayment);
      document.getElementById("accountingInvoicesBody").addEventListener("click", startInvoicePayment);
      document.getElementById("paymentForm").addEventListener("submit", async function (event) {
        event.preventDefault();
        try {
          const result = await api("/api/invoices/" + activePaymentInvoice + "/payments", {
            method: "POST",
            body: {
              amount: Number(document.getElementById("paymentAmount").value),
              paymentDate: document.getElementById("paymentDate").value,
              method: document.getElementById("paymentMethod").value
            }
          });
          document.getElementById("paymentDialog").close();
          await refreshAll();
          showToast("บันทึกการชำระแล้ว · ใบเสร็จ " + result.receiptNo + (result.balance ? " · คงค้าง " + money(result.balance) : ""));
        } catch (error) {
          showError(error);
        }
      });

      function filterInvoices() {
        const status = document.getElementById("invoiceFilter").value;
        let visible = 0;
        document.querySelectorAll("#invoicesBody tr").forEach(function (row) {
          const matches = !status || row.dataset.payment === status;
          row.hidden = !matches;
          if (matches) visible++;
        });
        document.getElementById("emptyInvoices").hidden = visible !== 0;
      }
      function filterAccountingInvoices() {
        const status = document.getElementById("accountingInvoiceFilter").value;
        const query = document.getElementById("accountingInvoiceSearch").value.trim().toLowerCase();
        let visible = 0;
        document.querySelectorAll("#accountingInvoicesBody tr").forEach(function (row) {
          const matches = (!status || row.dataset.payment === { unpaid: "รอชำระ", partial: "ชำระบางส่วน", paid: "ชำระแล้ว" }[status]) &&
            row.textContent.toLowerCase().indexOf(query) !== -1;
          row.hidden = !matches;
          if (matches) visible++;
        });
        document.getElementById("emptyAccountingInvoices").hidden = visible !== 0;
      }
      document.getElementById("invoiceFilter").addEventListener("change", function () {
        filterInvoices();
      });
      document.getElementById("accountingInvoiceFilter").addEventListener("change", filterAccountingInvoices);
      document.getElementById("accountingInvoiceSearch").addEventListener("input", filterAccountingInvoices);
      document.querySelectorAll("[data-accounting-tab]").forEach(function (tab) {
        tab.addEventListener("click", function () {
          const panelName = tab.dataset.accountingTab;
          document.querySelectorAll("[data-accounting-tab]").forEach(function (item) {
            const active = item === tab;
            item.classList.toggle("active", active);
            item.setAttribute("aria-selected", active ? "true" : "false");
          });
          document.querySelectorAll(".accounting-panel").forEach(function (panel) {
            panel.hidden = panel.id !== "accounting" + panelName.charAt(0).toUpperCase() + panelName.slice(1) + "Panel";
          });
        });
      });
      document.getElementById("deliveriesBody").addEventListener("click", function (event) {
        const button = event.target.closest("[data-delivery-action]");
        if (!button) return;
        confirmDelivery(button.dataset.deliveryId, false);
      });
      document.getElementById("storeDeliveriesBody").addEventListener("click", function (event) {
        const button = event.target.closest("[data-store-delivery-action]");
        if (!button) return;
        confirmDelivery(button.dataset.deliveryId, false);
      });
      document.getElementById("storeDeliverySearch").addEventListener("input", async function () {
        const deliveries = await api("/api/deliveries").catch(function () { return []; });
        renderStoreDeliveries(deliveries);
      });

      async function confirmDelivery(deliveryId, partial) {
        try {
          const result = await api("/api/deliveries/" + deliveryId + "/confirm", {
            method: "POST",
            body: { partial: Boolean(partial) }
          });
          document.getElementById("stockWarningDialog").close();
          await refreshAll();
          showToast(result.status === "delivered" ? "ยืนยันการจัดส่งครบแล้ว" : "บันทึกการจัดส่งบางส่วนแล้ว");
        } catch (error) {
          if (error.code === "INSUFFICIENT_STOCK" && error.details && error.details.items) {
            showStockWarning(error.details.items, function () { return confirmDelivery(deliveryId, true); });
          } else {
            showError(error);
          }
        }
      }

      async function refreshReports() {
        if (currentUser && currentUser.role === "store") {
          const dateValue = document.getElementById("stockAsOf").value || todayIso();
          const [stock, movements] = await Promise.all([
            api("/api/stock/as-of?date=" + encodeURIComponent(dateValue)),
            api("/api/stock/movements")
          ]);
          const stockValue = stock.reduce(function (sum, item) { return sum + item.stock * item.price; }, 0);
          document.getElementById("reportStockSku").textContent = stock.length + " SKU";
          document.getElementById("reportStockValue").textContent = money(stockValue);
          document.getElementById("reportLowStock").textContent = stock.filter(function (item) { return item.stock < item.minimumStock; }).length + " รายการ";
          document.getElementById("reportMovementCount").textContent = movements.length + " รายการ";
          const date = new Date(dateValue + "T00:00:00");
          document.getElementById("stockReportDate").textContent = "ณ วันที่ " + new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "long", year: "numeric" }).format(date);
          return;
        }
        const mode = document.getElementById("compareMode").value;
        const now = new Date();
        const year = now.getFullYear();
        const month = now.getMonth();
        const day = todayIso();
        const currentFrom = [year, String(month + 1).padStart(2, "0"), "01"].join("-");
        const previousStart = mode === "mom"
          ? new Date(year, month - 1, 1)
          : new Date(year - 1, month, 1);
        const previousEnd = mode === "mom"
          ? new Date(year, month - 1, Math.min(now.getDate(), new Date(year, month, 0).getDate()))
          : new Date(year - 1, month, Math.min(now.getDate(), new Date(year - 1, month + 1, 0).getDate()));
        const toIso = function (date) {
          return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
        };
        const category = document.getElementById("reportCategory").value;
        const params = new URLSearchParams({
          from: currentFrom,
          to: day,
          category: category
        });
        const previousParams = new URLSearchParams({
          from: toIso(previousStart),
          to: toIso(previousEnd),
          category: category
        });
        const currentLabel = new Intl.DateTimeFormat("th-TH", { month: "short", year: "2-digit" }).format(now);
        const previousLabel = mode === "mom"
          ? new Intl.DateTimeFormat("th-TH", { month: "long", year: "numeric" }).format(previousStart)
          : "ปี " + (year - 1 + 543);
        const dateValue = document.getElementById("stockAsOf").value;
        if (dateValue) {
          const requests = [
            api("/api/reports/sales?" + params.toString()),
            api("/api/reports/sales?" + previousParams.toString())
          ];
          requests.push(
            api("/api/stock/as-of?date=" + encodeURIComponent(dateValue)),
            api("/api/stock/movements")
          );
          const results = await Promise.all(requests);
          const current = results[0];
          const previous = results[1];
          const stock = results[2] || [];
          const movements = results[3] || [];
          const currentSales = Number(current.sales) || 0;
          const previousSales = Number(previous.sales) || 0;
          const difference = currentSales - previousSales;
          const percentage = previousSales ? difference / previousSales * 100 : null;
          document.getElementById("reportCurrentSales").textContent = money(currentSales);
          document.getElementById("reportCurrentNote").textContent = "ยอดขายรวม · " + current.invoiceCount + " ใบแจ้งหนี้";
          document.getElementById("reportPreviousSales").textContent = money(previousSales);
          document.getElementById("reportPreviousNote").textContent = "ยอดขายรวม · " + previous.invoiceCount + " ใบแจ้งหนี้";
          document.getElementById("reportChange").textContent = percentage === null
            ? (currentSales ? "ใหม่" : "0.0%")
            : (difference >= 0 ? "+" : "") + percentage.toFixed(1) + "%";
          document.getElementById("reportChange").style.color = difference >= 0 ? "var(--green)" : "var(--red)";
          document.getElementById("reportChangeNote").textContent = percentage === null
            ? (currentSales ? "ไม่มีข้อมูลในช่วงเวลาเปรียบเทียบ" : "ไม่มีการเปลี่ยนแปลง")
            : (difference > 0 ? "เพิ่มขึ้น " : difference < 0 ? "ลดลง " : "ไม่มีการเปลี่ยนแปลง ") + (difference ? money(Math.abs(difference)) : "");
          const chartCurrent = document.getElementById("reportChartCurrent");
          const chartPrevious = document.getElementById("reportChartPrevious");
          const chartMax = Math.max(currentSales, previousSales);
          const chartCurrentHeight = chartMax ? currentSales / chartMax * 130 : 0;
          const chartPreviousHeight = chartMax ? previousSales / chartMax * 130 : 0;
          chartCurrent.setAttribute("y", String(166 - chartCurrentHeight));
          chartCurrent.setAttribute("height", String(chartCurrentHeight));
          chartPrevious.setAttribute("y", String(166 - chartPreviousHeight));
          chartPrevious.setAttribute("height", String(chartPreviousHeight));
          document.getElementById("reportChartCurrentLabel").textContent = currentLabel || "ช่วงนี้";
          document.getElementById("reportChartPreviousLabel").textContent = previousLabel || "ช่วงก่อน";
          reportProductRows = current.products;
          const reportBody = document.getElementById("reportProductRows");
          reportBody.replaceChildren();
          const totalProductSales = current.products.reduce(function (sum, product) { return sum + product.sales; }, 0);
          current.products.forEach(function (product) {
            const row = document.createElement("tr");
            addTextCell(row, product.productName);
            addTextCell(row, product.category);
            addTextCell(row, product.quantity + " " + product.unit, "text-right");
            addTextCell(row, money(product.sales), "text-right");
            addTextCell(row, (totalProductSales ? product.sales / totalProductSales * 100 : 0).toFixed(1) + "%", "text-right");
            reportBody.appendChild(row);
          });
          const stockValue = stock.reduce(function (sum, item) { return sum + item.stock * item.price; }, 0);
          document.getElementById("reportStockSku").textContent = stock.length + " SKU";
          document.getElementById("reportStockValue").textContent = money(stockValue);
          document.getElementById("reportLowStock").textContent = stock.filter(function (item) { return item.stock < item.minimumStock; }).length + " รายการ";
          document.getElementById("reportMovementCount").textContent = movements.length + " รายการ";
          const date = new Date(dateValue + "T00:00:00");
          document.getElementById("stockReportDate").textContent = "ณ วันที่ " + new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "long", year: "numeric" }).format(date);
        }
        document.getElementById("compareCaption").textContent = currentLabel + " เทียบกับ " + previousLabel;
      }
      document.getElementById("applyReport").addEventListener("click", function () {
        refreshReports().then(function () { showToast("อัปเดตรายงานแล้ว"); }).catch(showError);
      });
      document.getElementById("exportReport").addEventListener("click", async function () {
        try {
          await refreshReports();
          showToast("เตรียมส่งออกรายงานเป็น PDF");
          printView("print-report");
        } catch (error) {
          showError(error);
        }
      });
      document.getElementById("stockDateReport").addEventListener("click", function () {
        document.getElementById("stockAsOf").value = todayIso();
        navigate("reports");
        refreshReports().then(function () { showToast("แสดงสต็อกย้อนหลังแล้ว"); }).catch(showError);
      });
      document.getElementById("refreshStockSummary").addEventListener("click", function () {
        refreshMonthlyStock().then(function () { showToast("อัปเดตรายงานสต็อกแล้ว"); }).catch(showError);
      });

      function filterDocs() {
        const query = document.getElementById("docSearch").value.trim().toLowerCase();
        const status = document.getElementById("statusFilter").value;
        let visible = 0;
        document.querySelectorAll("#docsBody tr").forEach(function (row) {
          const matches = row.textContent.toLowerCase().indexOf(query) !== -1 && (!status || row.dataset.status === status);
          row.hidden = !matches;
          if (matches) visible++;
        });
        document.getElementById("emptyDocs").hidden = visible !== 0;
      }
      document.getElementById("docSearch").addEventListener("input", filterDocs);
      document.getElementById("statusFilter").addEventListener("change", filterDocs);
      document.getElementById("periodFilter").addEventListener("change", async function () {
        try {
          renderDashboard(await api("/api/dashboard?period=" + encodeURIComponent(this.value)), this.value);
          showToast("แสดงยอดขาย" + this.options[this.selectedIndex].text);
        } catch (error) {
          showError(error);
        }
      });
      document.getElementById("stockAsOf").value = todayIso();
      document.getElementById("stockSummaryMonth").value = currentMonthIso();
      initializeApp();
    }());
