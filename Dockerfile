FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY vendor ./vendor
RUN npm install
COPY . .
RUN npm run build
CMD ["npm", "run", "start"] 
